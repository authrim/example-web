// These tests load the real SDK bundle. Only authentication server responses are fixtures.
import { test as nodeTest, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { webcrypto, createHash } from "node:crypto";
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const { chromium } = await import(
  pathToFileURL(
    resolve(
      root,
      process.env.PLAYWRIGHT_MODULE ??
        "../authrim/node_modules/@playwright/test/index.mjs",
    ),
  ).href
);

const bundle = await readFile(
  resolve(
    root,
    process.env.AUTHRIM_WEB_BUNDLE ??
      "../js-web/dist/authrim-web.umd.global.js",
  ),
  "utf8",
);
const test = (name, run) => nodeTest(name, { timeout: 20000 }, run);
let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
});

async function fixture(options = {}) {
  const key = await webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = {
    ...(await webcrypto.subtle.exportKey("jwk", key.publicKey)),
    kid: "issuer-key",
    alg: "ES256",
    use: "sig",
  };
  const encode = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
  async function sign(payload) {
    const input =
      encode({ alg: "ES256", kid: "issuer-key", typ: "JWT" }) +
      "." +
      encode(payload);
    const signature = await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key.privateKey,
      Buffer.from(input),
    );
    return input + "." + Buffer.from(signature).toString("base64url");
  }
  const state = {
    nonce: "",
    flows: new Map(),
    requests: [],
    verifications: 0,
    tokenFailures: options.tokenFailures ?? 0,
    userInfoFail: false,
    logoutFail: false,
    errors: [],
  };
  let origin, issuer;
  const clientId = "example-client";
  const server = createServer(async (req, res) => {
    const json = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, origin),
        path = url.pathname;
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = req.headers["content-type"]?.includes("application/json")
        ? raw
          ? JSON.parse(raw)
          : {}
        : new URLSearchParams(raw);
      state.requests.push({
        path,
        body,
        headers: req.headers,
        query: url.searchParams,
      });
      if (path === "/demo/config.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        res.end(
          "window.AUTHRIM_CONFIG=" +
            JSON.stringify({
              issuer,
              clientId,
              scopes: "openid profile email",
              enableSSO: options.sso === true,
              profile: "token",
            }) +
            ";",
        );
        return;
      }
      if (path.endsWith("/.well-known/openid-configuration"))
        return json({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
          userinfo_endpoint: issuer + "/userinfo",
          jwks_uri: issuer + "/jwks",
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["ES256"],
          code_challenge_methods_supported: ["S256"],
          dpop_signing_alg_values_supported: ["ES256"],
          authorization_response_iss_parameter_supported: true,
        });
      if (path === "/jwks") return json({ keys: [jwk] });
      if (path === "/authorize") {
        state.nonce = url.searchParams.get("nonce");
        assert.ok(state.nonce);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.equal(url.searchParams.get("scope"), "openid profile email");
        assert.equal(url.searchParams.get("resource"), issuer);
        const target = new URL(url.searchParams.get("redirect_uri"));
        assert.equal(target.pathname, "/demo/callback.html");
        if (options.noSsoSession && url.searchParams.get("prompt") === "none") {
          target.searchParams.set("error", "login_required");
          target.searchParams.set("state", url.searchParams.get("state"));
          res.writeHead(302, { location: target.href });
          res.end();
          return;
        }
        target.searchParams.set("code", "oauth-code");
        target.searchParams.set("state", url.searchParams.get("state"));
        target.searchParams.set("iss", issuer);
        res.writeHead(302, { location: target.href });
        res.end();
        return;
      }
      if (path === "/api/v1/login/interactions/start") {
        let flow = state.flows.get(body.resume_interaction_id);
        if (body.resume_interaction_id && !flow)
          return json(
            {
              error: "interaction_not_found",
              error_description: "Flow interaction was not found or expired",
              error_code: "AR_FLOW_RUNTIME_ERROR",
            },
            404,
          );
        if (!flow) {
          const id = "flow-" + (state.flows.size + 1),
            kind = body.flow_kind ?? "login";
          const auth = {
            id: "auth",
            source_node_id: "auth",
            component:
              kind === "registration"
                ? "registration_method_selector"
                : "authentication_method_selector",
            render: true,
            config: {
              output_handles: options.handles ?? [
                "passkey",
                "mail_otp",
                "google",
              ],
            },
          };
          const complete = {
            id: "complete",
            source_node_id: "complete",
            component: "completion",
            render: false,
          };
          const steps = [
            auth,
            ...(options.multi
              ? [
                  {
                    id: "consent",
                    source_node_id: "consent",
                    component: "consent_policy",
                    render: true,
                  },
                ]
              : []),
            complete,
          ];
          flow = {
            schema_version: "authrim.login_ui.contract.v1",
            interaction: {
              id,
              state: "active",
              flow_id: "f",
              flow_version_id: "v",
              current_node_id: "auth",
              current_step_id: "auth",
              current_visit_id: "visit-1",
              expires_at: Math.floor(Date.now() / 1000) + 600,
            },
            contract: { flow_kind: kind, ui: { steps } },
            contract_hash: "hash",
            signature: "signature",
            expires_in: 600,
          };
          state.flows.set(id, flow);
        }
        const authentication =
          flow.interaction.state === "completed" &&
          req.headers["x-authrim-flow-authorization"] === flow.authorization
            ? {
                direct_auth_artifact: "final-" + flow.interaction.id,
                expires_in: 60,
              }
            : undefined;
        return json({
          ...flow,
          authorization: undefined,
          authentication,
          resumed: !!body.resume_interaction_id,
        });
      }
      const flowRequest = path.match(
        /^\/api\/v1\/login\/interactions\/([^/]+)\/(authenticate|submit)$/,
      );
      if (flowRequest) {
        const flow = state.flows.get(flowRequest[1]);
        assert.ok(flow);
        assert.equal(body.contract_hash, flow.contract_hash);
        assert.equal(body.signature, flow.signature);
        assert.ok(req.headers.dpop);
        if (flowRequest[2] === "authenticate") {
          assert.equal(body.client_id, clientId);
          assert.match(body.code_verifier, /^[A-Za-z0-9._~-]{43,128}$/);
          assert.match(
            body.direct_auth_artifact,
            /^(email|passkey|social)-artifact$/,
          );
          flow.authorization = "flow_auth:" + flow.interaction.id;
          return json({
            flow_authorization: flow.authorization,
            expires_in: 600,
          });
        }
        assert.equal(
          req.headers["x-authrim-flow-authorization"],
          flow.authorization,
        );
        const current = flow.contract.ui.steps.find(
          (step) => step.id === flow.interaction.current_step_id,
        );
        assert.equal(body.step_id, current.id);
        if (current.id === "auth") {
          assert.ok(
            current.config.output_handles.includes(body.selected_handle),
          );
          flow.interaction.current_step_id = "complete";
          flow.interaction.current_visit_id = "visit-2";
          return json({
            interaction: flow.interaction,
            step: flow.contract.ui.steps.at(-1),
            completed: false,
            output: null,
          });
        }
        assert.equal(current.id, "complete");
        flow.interaction.state = "completed";
        flow.interaction.current_step_id = null;
        flow.interaction.current_visit_id = null;
        flow.output = { action: "continue_protocol" };
        return json({
          interaction: flow.interaction,
          step: null,
          completed: true,
          output: flow.output,
          authentication: {
            direct_auth_artifact: "final-" + flow.interaction.id,
            expires_in: 60,
          },
        });
      }
      if (path.endsWith("/passkey/signup/start")) {
        assert.equal(
          state.flows.get(req.headers["x-authrim-interaction-id"])?.contract
            .flow_kind,
          "registration",
        );
        return json({
          challenge_id: "passkey-signup",
          options: {
            rp: { id: "localhost", name: "Example" },
            user: {
              id: encode("account-1"),
              name: body.email,
              displayName: body.email,
            },
            challenge: encode("signup-challenge"),
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            timeout: 10000,
            attestation: "none",
            authenticatorSelection: {
              residentKey: "required",
              userVerification: "required",
            },
          },
        });
      }
      if (path.endsWith("/passkey/login/start")) {
        assert.equal(
          state.flows.get(req.headers["x-authrim-interaction-id"])?.contract
            .flow_kind,
          "login",
        );
        return json({
          challenge_id: "passkey-login",
          options: {
            rpId: "localhost",
            challenge: encode("login-challenge"),
            timeout: 10000,
            allowCredentials: [],
            userVerification: "required",
          },
        });
      }
      if (
        path.endsWith("/passkey/signup/finish") ||
        path.endsWith("/passkey/login/finish")
      ) {
        assert.ok(body.credential.response.clientDataJSON);
        assert.ok(body.credential.id);
        return json({
          direct_auth_artifact: "passkey-artifact",
          expires_in: 60,
        });
      }
      if (path.endsWith("/email-code/send")) {
        assert.ok(req.headers["x-authrim-interaction-id"]);
        assert.ok(body.code_challenge);
        return json({
          attempt_id: "attempt-1",
          expires_in: 300,
          masked_email: "u***@example.com",
        });
      }
      if (path.endsWith("/email-code/verify")) {
        state.verifications++;
        return body.code === "123456"
          ? json({ direct_auth_artifact: "email-artifact", expires_in: 60 })
          : json(
              {
                error: "invalid_code",
                error_description: "Incorrect verification code",
              },
              400,
            );
      }
      if (path.startsWith("/auth/external/") && path.endsWith("/start")) {
        assert.equal(url.searchParams.get("scope"), "openid profile email");
        assert.ok(url.searchParams.get("state"));
        const target = new URL(url.searchParams.get("redirect_uri"));
        target.searchParams.set(
          options.socialCode ? "code" : "handoff_token",
          "social-artifact",
        );
        target.searchParams.set("state", url.searchParams.get("state"));
        res.writeHead(302, { location: target.href });
        res.end();
        return;
      }
      if (path === "/handoff/verify") {
        assert.ok(req.headers.dpop);
        assert.equal(body.response_mode, "direct_auth");
        assert.ok(body.state);
        return json({
          direct_auth_artifact: "social-artifact",
          expires_in: 60,
          provider_id: "google",
        });
      }
      if (path === "/token") {
        if (
          body.get("grant_type") ===
          "urn:authrim:params:oauth:grant-type:direct-auth-finish"
        ) {
          const flow = state.flows.get(
            String(body.get("direct_auth_artifact")).replace(/^final-/, ""),
          );
          assert.ok(flow);
          assert.equal(flow.interaction.state, "completed");
        }
        if (state.tokenFailures > 0) {
          state.tokenFailures--;
          return json(
            {
              error: "temporarily_unavailable",
              error_description: "Exchange unavailable",
            },
            503,
          );
        }
        assert.equal(body.get("resource"), issuer);
        assert.ok(req.headers.dpop);
        const header = JSON.parse(
          Buffer.from(req.headers.dpop.split(".")[0], "base64url"),
        );
        const publicKey = await webcrypto.subtle.importKey(
          "jwk",
          header.jwk,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        );
        assert.equal(
          await webcrypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" },
            publicKey,
            Buffer.from(req.headers.dpop.split(".")[2], "base64url"),
            Buffer.from(req.headers.dpop.split(".").slice(0, 2).join(".")),
          ),
          true,
        );
        const { crv, kty, x, y } = header.jwk;
        const jkt = createHash("sha256")
          .update(JSON.stringify({ crv, kty, x, y }))
          .digest("base64url");
        const now = Math.floor(Date.now() / 1000);
        const access = await sign({
          iss: issuer,
          sub: "pairwise-user",
          aud: issuer,
          iat: now,
          exp: now + 3600,
          cnf: { jkt },
          authrim_roles: ["reader"],
        });
        return json({
          access_token: access,
          token_type: "DPoP",
          expires_in: 3600,
          scope: "openid profile email",
          ...(body.get("grant_type") === "authorization_code"
            ? {
                id_token: await sign({
                  iss: issuer,
                  sub: "pairwise-user",
                  aud: clientId,
                  iat: now,
                  exp: now + 3600,
                  nonce: state.nonce,
                }),
              }
            : {}),
        });
      }
      if (path === "/userinfo") {
        if (state.userInfoFail)
          return json({ error: "temporarily_unavailable" }, 503);
        assert.match(req.headers.authorization, /^DPoP /);
        assert.ok(req.headers.dpop);
        return json({
          sub: "pairwise-user",
          name: "Example User",
          email: "user@example.com",
          email_verified: true,
        });
      }
      if (path.endsWith("/api/v1/auth/direct/logout"))
        return state.logoutFail
          ? json({ error: "temporarily_unavailable" }, 503)
          : json({ success: true });
      if (path.startsWith("/demo/")) {
        const file = path.slice("/demo/".length) || "index.html";
        const location = resolve(root, file);
        assert.ok(location.startsWith(root + "/"));
        const data = await readFile(location);
        res.writeHead(200, {
          "Content-Type":
            {
              ".html": "text/html",
              ".js": "text/javascript",
              ".css": "text/css",
            }[extname(file)] ?? "application/octet-stream",
        });
        res.end(data);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch (error) {
      state.errors.push(error);
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(error.message);
    }
  });
  await new Promise((r) => server.listen(0, "localhost", r));
  origin = "http://localhost:" + server.address().port;
  issuer = origin;
  const context = await browser.newContext();
  context.setDefaultTimeout(10000);
  context.setDefaultNavigationTimeout(10000);
  await context.route("https://unpkg.com/@authrim/web@0.2.2/**", (route) =>
    route.fulfill({ contentType: "text/javascript", body: bundle }),
  );
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return {
    page,
    context,
    state,
    origin,
    issuer,
    async goto(name) {
      await page.goto(origin + "/demo/" + name + ".html");
    },
    async close() {
      await context.close();
      await new Promise((r) => server.close(r));
      assert.deepEqual(state.errors, []);
      assert.deepEqual(pageErrors, []);
    },
  };
}

async function emailSignIn(f) {
  await f.goto("login");
  await f.page.locator("#send-code-btn").waitFor({ state: "visible" });
  await f.page.locator("#email-input").fill("user@example.com");
  await f.page.locator("#send-code-btn").click();
  await f.page.locator("#code-step").waitFor({ state: "visible" });
  await f.page.locator("#code-input").fill("123456");
  await f.page.locator("#verify-code-btn").click();
  await f.page.waitForURL("**/demo/index.html");
  await f.page.locator("#logged-in").waitFor({ state: "visible" });
}

test("logged-out login stays on the page and follows passkey-only service policy", async () => {
  const f = await fixture({ handles: ["passkey"] });
  try {
    await f.goto("login");
    await f.page.waitForFunction(
      () => !document.querySelector("#hosted-login-btn").disabled,
    );
    await f.page.waitForTimeout(200);
    assert.match(f.page.url(), /login.html$/);
    assert.equal(await f.page.locator("#email-step").isVisible(), false);
    assert.equal(await f.page.locator(".social-buttons").isVisible(), false);
    assert.equal(await f.page.locator("#passkey-login-btn").isVisible(), true);
  } finally {
    await f.close();
  }
});

test("expired stored interactions restart only the RP's configured Flow on reload", async () => {
  const f = await fixture({ handles: ["passkey"] });
  try {
    await f.goto("login");
    await f.page.waitForFunction(
      () => !document.querySelector("#passkey-login-btn").disabled,
    );
    f.state.flows.clear();
    await f.page.reload();
    await f.page.waitForFunction(
      () => !document.querySelector("#passkey-login-btn").disabled,
    );
    assert.equal(await f.page.locator("#status").isVisible(), false);
    const starts = f.state.requests.filter((r) =>
      r.path.endsWith("/interactions/start"),
    );
    assert.equal(starts.length, 3);
    assert.ok(starts[1].body.resume_interaction_id);
    assert.equal(starts[2].body.flow_kind, "login");
    assert.equal(starts[2].body.client_id, "example-client");
    assert.equal(starts[2].body.resume_interaction_id, undefined);
  } finally {
    await f.close();
  }
});

test("email reload, wrong-code retry and page navigation use real SDK session storage and UserInfo", async () => {
  const f = await fixture();
  try {
    await f.goto("login");
    await f.page.locator("#email-input").fill("user@example.com");
    await f.page.locator("#send-code-btn").click();
    await f.page.locator("#code-step").waitFor({ state: "visible" });
    await f.page.reload();
    await f.page.locator("#code-step").waitFor({ state: "visible" });
    assert.equal(
      await f.page.locator("#sent-email").textContent(),
      "user@example.com",
    );
    await f.page.locator("#code-input").fill("000000");
    await f.page.locator("#verify-code-btn").click();
    await f.page.locator("#status.status-error").waitFor({ state: "visible" });
    await f.page.locator("#code-input").fill("123456");
    await f.page.locator("#verify-code-btn").click();
    await f.page.waitForURL("**/demo/index.html");
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
    await f.goto("profile");
    await f.page.locator("#profile").waitFor({ state: "visible" });
    assert.equal(
      await f.page.locator("#user-id").textContent(),
      "pairwise-user",
    );
    assert.equal(
      await f.page.locator("#user-email-verified").textContent(),
      "Yes",
    );
    await f.page.reload();
    await f.page.locator("#profile").waitFor({ state: "visible" });
    await f.page.locator("#logout-btn").click();
    await f.page.waitForURL("**/demo/index.html");
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
    assert.equal(f.state.verifications, 2);
  } finally {
    await f.close();
  }
});

for (const reload of [true, false])
  test(`an uncertain token exchange resumes ${reload ? "after reload" : "on retry"} without consuming OTP again`, async () => {
    const f = await fixture({ tokenFailures: 1 });
    try {
      await f.goto("login");
      await f.page.locator("#email-input").fill("user@example.com");
      await f.page.locator("#send-code-btn").click();
      await f.page.locator("#code-step").waitFor({ state: "visible" });
      await f.page.locator("#code-input").fill("123456");
      await f.page.locator("#verify-code-btn").click();
      await f.page
        .locator("#status.status-error")
        .waitFor({ state: "visible" });
      if (reload) await f.page.reload();
      else
        await f.page.getByRole("button", { name: "Complete Sign In" }).click();
      await f.page.waitForURL("**/demo/index.html");
      await f.page.locator("#logged-in").waitFor({ state: "visible" });
      assert.equal(f.state.verifications, 1);
    } finally {
      await f.close();
    }
  });

for (const socialCode of [false, true])
  test(
    "Social " +
      (socialCode ? "code" : "handoff") +
      " completes the current contract and survives callback navigation",
    async () => {
      const f = await fixture({ socialCode });
      try {
        await f.goto("login");
        await f.page.locator("#google-btn").click();
        await f.page.waitForURL("**/demo/index.html");
        await f.page.locator("#logged-in").waitFor({ state: "visible" });
        assert.ok(
          f.state.requests.some(
            (r) =>
              r.path === "/token" && r.body.get("provider_id") === "google",
          ),
        );
        if (!socialCode)
          assert.ok(f.state.requests.some((r) => r.path === "/handoff/verify"));
      } finally {
        await f.close();
      }
    },
  );

test("advanced Flows delegate to hosted OAuth with configured scope, PKCE, nonce and subpath callback", async () => {
  const f = await fixture({ multi: true });
  try {
    await f.goto("login");
    await f.page.locator("#flow-help").waitFor({ state: "visible" });
    assert.equal(await f.page.locator("#send-code-btn").isVisible(), false);
    await f.page.locator("#hosted-login-btn").click();
    await f.page.waitForURL("**/demo/index.html");
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
    assert.ok(f.state.requests.some((r) => r.path === "/authorize"));
  } finally {
    await f.close();
  }
});

test("a logged-out home retains the SSO action and sign-out errors are displayed", async () => {
  const f = await fixture();
  try {
    await f.goto("index");
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
    await f.page.locator("#sso-login-btn").click();
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
    await f.page.evaluate(() => {
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (key) {
        if (key.endsWith(":tokens")) throw new Error("Storage unavailable");
        return remove.call(this, key);
      };
    });
    await f.page.locator("#logout-btn").click();
    await f.page.locator("#error").waitFor({ state: "visible" });
    assert.match(
      await f.page.locator("#error-message").textContent(),
      /Storage unavailable/,
    );
  } finally {
    await f.close();
  }
});

test("UserInfo outage is displayed rather than reported as logged out", async () => {
  const f = await fixture();
  try {
    await emailSignIn(f);
    f.state.userInfoFail = true;
    await f.goto("index");
    await f.page.locator("#error").waitFor({ state: "visible" });
    assert.equal(await f.page.locator("#logged-out").isVisible(), false);
  } finally {
    await f.close();
  }
});

for (const socialCode of [false, true])
  test(
    "Social popup forwards " +
      (socialCode ? "code" : "handoff") +
      " and state to the real originating SDK",
    async () => {
      const f = await fixture({ socialCode });
      try {
        await f.goto("login");
        await f.page.waitForFunction(
          () => !document.querySelector("#send-code-btn").disabled,
        );
        const result = await f.page.evaluate(async () => {
          const { initializeAuth } = await import("./js/auth.js");
          const auth = await initializeAuth();
          return auth.social.loginWithPopup("google", {
            redirectUri: new URL("callback.html", location.href).href,
          });
        });
        assert.equal(result.error, null);
        await f.page.reload();
        await f.page.waitForURL("**/demo/index.html");
        await f.page.locator("#logged-in").waitFor({ state: "visible" });
      } finally {
        await f.close();
      }
    },
  );

test("ambiguous callbacks fail without redeeming credentials", async () => {
  const f = await fixture();
  try {
    await f.page.goto(
      f.origin + "/demo/callback.html?code=a&handoff_token=b&state=c",
    );
    await f.page.locator("#error").waitFor({ state: "visible" });
    assert.match(
      await f.page.locator("#error-message").textContent(),
      /Ambiguous/,
    );
    assert.equal(
      f.state.requests.some(
        (r) => r.path === "/token" || r.path === "/handoff/verify",
      ),
      false,
    );
  } finally {
    await f.close();
  }
});

test("token-profile sign-out clears local credentials when server notification fails", async () => {
  const f = await fixture();
  try {
    await emailSignIn(f);
    f.state.logoutFail = true;
    await f.page.locator("#logout-btn").click();
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
    await f.page.reload();
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
  } finally {
    await f.close();
  }
});

test("email-only policy hides the passkey login button with the actual page stylesheet", async () => {
  const f = await fixture({ handles: ["mail_otp"] });
  try {
    await f.goto("login");
    await f.page.waitForFunction(
      () => !document.querySelector("#send-code-btn").disabled,
    );
    assert.equal(await f.page.locator("#passkey-login-btn").isVisible(), false);
    assert.equal(await f.page.locator("#send-code-btn").isVisible(), true);
  } finally {
    await f.close();
  }
});

test("optional silent SSO login_required displays logged-out state and preserves manual sign-in", async () => {
  const f = await fixture({ sso: true, noSsoSession: true });
  try {
    await f.goto("index");
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
    assert.equal(await f.page.locator("#error").isVisible(), false);
    await f.page.locator("#sso-login-btn").click();
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
  } finally {
    await f.close();
  }
});

test("Passkey signup and login use real WebAuthn and their separate published Flows", async () => {
  const f = await fixture({ handles: ["passkey"] });
  try {
    const cdp = await f.context.newCDPSession(f.page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    f.page.on("dialog", (dialog) => dialog.accept("user@example.com"));
    await f.goto("login");
    await f.page.locator("#passkey-signup-btn").click();
    await f.page.waitForURL("**/demo/index.html");
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
    await f.page.locator("#logout-btn").click();
    await f.page.locator("#logged-out").waitFor({ state: "visible" });
    await f.goto("login");
    await f.page.locator("#passkey-login-btn").click();
    await f.page.waitForURL("**/demo/index.html");
    await f.page.locator("#logged-in").waitFor({ state: "visible" });
    assert.ok(
      f.state.requests.some((r) => r.path.endsWith("/passkey/signup/finish")),
    );
    assert.ok(
      f.state.requests.some((r) => r.path.endsWith("/passkey/login/finish")),
    );
  } finally {
    await f.close();
  }
});
