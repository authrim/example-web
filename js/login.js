import {
  initializeAuth,
  requireData,
  startOAuth,
  startSocial,
  setButtonLoading,
  loginMethods,
} from "./auth.js";

const $ = (id) => document.getElementById(id);
const originalProviders = new Map(
  [...document.querySelectorAll(".social-buttons button")].map((button) => [
    button.id.replace("-btn", ""),
    button,
  ]),
);
let auth;
let currentEmail = "";
let exchangePending = false;
const showStatus = (message, type = "error") => {
  $("status").textContent = message;
  $("status").className = "status status-" + type;
};
async function run(button, operation) {
  setButtonLoading(button, true);
  $("status").classList.add("hidden");
  try {
    await operation();
  } catch (error) {
    showStatus(error.message);
  } finally {
    setButtonLoading(button, false);
  }
}
function showCode(pending) {
  currentEmail = pending.email;
  exchangePending = pending.phase === "exchange";
  $("sent-email").textContent = currentEmail;
  $("email-step").classList.add("hidden");
  $("code-step").classList.remove("hidden");
  $("code-input")
    .closest(".form-group")
    .classList.toggle("hidden", exchangePending);
  $("verify-code-btn").querySelector(".btn-text").textContent = exchangePending
    ? "Complete Sign In"
    : "Verify Code";
  $("verify-code-btn").disabled = false;
}
function renderMethods(view) {
  const methods = loginMethods(view);
  const supported = auth.passkey.isSupported();
  $("flow-help").classList.toggle("hidden", !methods.hosted);
  $("passkey-login-btn").classList.toggle("hidden", !methods.passkey);
  $("passkey-login-btn").disabled = !supported;
  // Registration has its own assigned Flow, which is checked only on explicit signup.
  $("passkey-signup-btn").classList.toggle("hidden", methods.hosted);
  $("passkey-signup-btn").disabled = !supported;
  $("passkey-login-btn")
    .closest(".card")
    .classList.toggle("hidden", methods.hosted);
  $("email-step").closest(".card").classList.toggle("hidden", !methods.email);
  $("send-code-btn").disabled = !methods.email;
  const container = document.querySelector(".social-buttons");
  container.replaceChildren();
  for (const provider of methods.providers) {
    const button =
      originalProviders.get(provider) ?? document.createElement("button");
    if (!originalProviders.has(provider)) {
      button.className = "btn btn-secondary";
      button.textContent = "Sign in with " + provider;
    }
    button.disabled = false;
    button.onclick = () => run(button, () => startSocial(auth, provider));
    container.append(button);
  }
  container
    .closest(".card")
    .classList.toggle("hidden", methods.providers.length === 0);
}
async function loginFlow() {
  const view =
    requireData(await auth.flow.get()) ?? requireData(await auth.flow.start());
  renderMethods(view);
  return view;
}

async function main() {
  try {
    auth = await initializeAuth();
    $("hosted-login-btn").disabled = false;
    $("hosted-login-btn").onclick = () =>
      run($("hosted-login-btn"), () => startOAuth(auth));
    setupTenantDiscovery();
    if (requireData(await auth.session.isAuthenticated())) {
      location.replace(new URL("index.html", location.href));
      return;
    }
    await loginFlow();
    // Resuming a completed Flow may finish a previously interrupted token exchange.
    if (requireData(await auth.session.isAuthenticated())) {
      location.replace(new URL("index.html", location.href));
      return;
    }
    const pending = auth.emailCode.getPendingVerification();
    if (pending) {
      showCode(pending);
      showStatus(
        exchangePending
          ? "Code accepted. Complete sign-in to retry the token exchange."
          : "Enter the verification code sent to your email.",
        "info",
      );
    }
    $("passkey-login-btn").onclick = () =>
      run($("passkey-login-btn"), async () => {
        requireData(await auth.passkey.login());
        location.href = new URL("index.html", location.href).href;
      });
    $("passkey-signup-btn").onclick = () =>
      run($("passkey-signup-btn"), async () => {
        let signedIn = false;
        try {
          const view = requireData(
            await auth.flow.start({ kind: "registration" }),
          );
          if (!loginMethods(view, "registration").passkey) {
            throw new Error(
              "This registration Flow needs additional steps. Continue with Authrim to sign up.",
            );
          }
          const email = prompt("Enter your email address for registration:");
          if (!email) return;
          requireData(await auth.passkey.signUp({ email }));
          signedIn = true;
          location.href = new URL("index.html", location.href).href;
        } finally {
          if (!signedIn) {
            const view = requireData(await auth.flow.start());
            renderMethods(view);
            $("email-step").classList.remove("hidden");
            $("code-step").classList.add("hidden");
            currentEmail = "";
          }
        }
      });
    $("send-code-btn").onclick = () =>
      run($("send-code-btn"), async () => {
        const email = $("email-input").value.trim();
        if (!email) throw new Error("Please enter an email address.");
        requireData(await auth.emailCode.send(email));
        showCode(auth.emailCode.getPendingVerification(email));
        $("code-input").focus();
        showStatus(
          "Verification code sent. Please check your email.",
          "success",
        );
      });
    $("verify-code-btn").onclick = () =>
      run($("verify-code-btn"), async () => {
        const code = exchangePending ? "" : $("code-input").value.trim();
        if (!exchangePending && !code)
          throw new Error("Please enter the verification code.");
        try {
          requireData(await auth.emailCode.verify(currentEmail, code));
          location.href = new URL("index.html", location.href).href;
        } finally {
          const pending = auth.emailCode.getPendingVerification(currentEmail);
          if (pending) showCode(pending);
        }
      });
    $("back-to-email-btn").onclick = () =>
      run($("back-to-email-btn"), async () => {
        await auth.emailCode.clearPendingVerification(currentEmail);
        const view = requireData(await auth.flow.start());
        renderMethods(view);
        currentEmail = "";
        exchangePending = false;
        $("email-step").classList.remove("hidden");
        $("code-step").classList.add("hidden");
        $("code-input").value = "";
      });
  } catch (error) {
    showStatus(error.message);
  }
}

function setupTenantDiscovery() {
  const config = window.AUTHRIM_CONFIG;
  if (!config.tenantDiscovery?.enabled) return;
  $("tenant-discovery-card").classList.remove("hidden");
  $("tenant-discovery-btn").disabled = false;
  $("tenant-discovery-btn").onclick = () =>
    run($("tenant-discovery-btn"), async () => {
      const client = new window.AuthrimWeb.TenantDiscoveryClient({
        baseUrl: config.tenantDiscovery.commonEntryUrl ?? config.issuer,
        http: {
          fetch: async (url, options) => {
            const response = await fetch(url, options);
            return {
              ok: response.ok,
              status: response.status,
              data: await response.json(),
              headers: Object.fromEntries(response.headers),
            };
          },
        },
      });
      const result = await client.discover({
        email: $("tenant-discovery-input").value.trim(),
      });
      if (result.status === "resolved") location.href = result.tenant.loginUrl;
      else
        showStatus(
          result.status === "multiple"
            ? "Multiple tenants matched. Use your tenant-specific login page."
            : "Tenant could not be resolved.",
        );
    });
}
main();
