import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sdkOptions,
  requireData,
  loginMethods,
  startSocial,
  callbackKind,
} from "../js/auth.js";
const config = { issuer: "https://auth.example.com", clientId: "app" };
const page = "https://app.example.com/demo/login.html";
function view(handles, overrides = {}) {
  const step = {
    id: "auth",
    component: "authentication_method_selector",
    render: true,
    config: { output_handles: handles },
    ...overrides,
  };
  return {
    interaction: { state: "active" },
    contract: { flow_kind: "login", ui: { steps: [step] } },
    step,
  };
}

test("all pages use the same explicit storage and subpath callback", () => {
  for (const name of ["login", "index", "callback", "profile"]) {
    const options = sdkOptions(
      config,
      page.replace("login.html", name + ".html"),
    );
    assert.deepEqual(options.storage, { storage: "sessionStorage" });
    assert.equal(
      options.redirectUri,
      "https://app.example.com/demo/callback.html",
    );
    assert.equal(options.silentLoginRedirectUri, options.redirectUri);
  }
});
test("UserInfo has an explicit issuer resource without overriding an API target", () => {
  assert.equal(sdkOptions(config, page).resource, config.issuer);
  assert.equal(
    sdkOptions({ ...config, issuer: config.issuer + "/" }, page).resource,
    config.issuer,
  );
  assert.equal(
    sdkOptions({ ...config, resource: "https://api.example.com" }, page)
      .resource,
    "https://api.example.com",
  );
  assert.equal(
    sdkOptions({ ...config, audience: "service-api" }, page).resource,
    undefined,
  );
});
test("scopes and API configuration are shared without passing application-only options", () => {
  const options = sdkOptions(
    {
      ...config,
      scopes: "openid  email",
      resource: "https://api.example.com",
      enableSSO: true,
      tenantDiscovery: { enabled: false },
      diagnostic: { enabled: false },
    },
    page,
  );
  assert.deepEqual(options.scopes, ["openid", "email"]);
  assert.equal(options.resource, "https://api.example.com");
  assert.equal("tenantDiscovery" in options, false);
  assert.equal("diagnostic" in options, false);
  assert.equal("enableSSO" in options, false);
});
test("rejects incomplete configuration and backend-only profiles", () => {
  assert.throws(() => sdkOptions({ issuer: config.issuer }, page), /configure/);
  assert.throws(
    () => sdkOptions({ ...config, profile: "cookie" }, page),
    /backend/,
  );
});
test("false auth data stays false and returned errors retain structured details", () => {
  assert.equal(requireData({ data: false, error: null }), false);
  assert.throws(
    () =>
      requireData({
        data: null,
        error: { message: "Policy unavailable", status: 503, retryable: true },
      }),
    (error) => error.status === 503 && error.retryable,
  );
});
test("a passkey-only Flow never offers email or a different provider", () => {
  assert.deepEqual(loginMethods(view(["passkey"])), {
    passkey: true,
    email: false,
    providers: [],
    hosted: false,
  });
});
test("provider handles and unsupported credential methods stay separate", () => {
  assert.deepEqual(
    loginMethods(
      view([
        "mail_otp",
        "google",
        "external_idp:campus",
        "totp",
        "directory_password",
      ]),
    ),
    {
      passkey: false,
      email: true,
      providers: ["google", "campus"],
      hosted: false,
    },
  );
});
test("screen visibility and widget methods limit offered credentials", () => {
  const result = loginMethods(
    view(["passkey", "mail_otp"], {
      component: "screen",
      config: {
        output_handles: ["passkey", "mail_otp"],
        screen: {
          fields: [
            { block_type: "layout_row", display_condition: { mode: "hidden" } },
            { block_type: "auth_widget", auth_method: "passkey" },
            { block_type: "layout_row" },
            { block_type: "auth_widget", auth_method: "mail_otp" },
          ],
        },
      },
    }),
  );
  assert.equal(result.passkey, false);
  assert.equal(result.email, true);
});
test("multi-screen and consent Flows require the hosted UI", () => {
  const multi = view(["passkey"]);
  multi.contract.ui.steps.push({
    id: "consent",
    component: "consent_policy",
    render: true,
  });
  assert.equal(loginMethods(multi).hosted, true);
  assert.equal(
    loginMethods(
      view(["passkey"], { content: { consent_policy: { items: [{}] } } }),
    ).hosted,
    true,
  );
});
test("custom fields and Human Verification require a UI capable of rendering them", () => {
  for (const block_type of [
    "identity_field",
    "security_verification",
    "consent_widget",
  ]) {
    assert.equal(
      loginMethods(
        view(["passkey"], {
          component: "screen",
          config: {
            output_handles: ["passkey"],
            screen: { fields: [{ block_type }] },
          },
        }),
      ).hosted,
      true,
    );
  }
});
test("registration uses its own contract and never reuses the login assignment", () => {
  const registration = view(["passkey"], {
    component: "registration_method_selector",
  });
  registration.contract.flow_kind = "registration";
  assert.equal(loginMethods(registration).passkey, false);
  assert.equal(loginMethods(registration, "registration").passkey, true);
});

test("Social navigation returns void, retains its callback route and has no per-call scopes", async () => {
  const stored = new Map();
  globalThis.window = { AUTHRIM_CONFIG: config, location: { href: page } };
  globalThis.sessionStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  };
  try {
    await startSocial(
      {
        social: {
          loginWithRedirect: async (provider, options) => {
            assert.equal(provider, "google");
            assert.equal(
              options.redirectUri,
              "https://app.example.com/demo/callback.html",
            );
            assert.equal("scopes" in options, false);
            assert.equal("state" in options, false);
          },
        },
      },
      "google",
    );
    assert.equal(callbackKind(), "social");
    await assert.rejects(
      () =>
        startSocial(
          {
            social: {
              loginWithRedirect: async () => {
                throw new Error("Policy denied");
              },
            },
          },
          "google",
        ),
      /Policy denied/,
    );
    assert.equal(callbackKind(), null);
  } finally {
    delete globalThis.window;
    delete globalThis.sessionStorage;
  }
});

test("a Flow with only unsupported methods delegates to the hosted login", () => {
  assert.equal(loginMethods(view(["totp", "directory_password"])).hosted, true);
});
