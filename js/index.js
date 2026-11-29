import {
  initializeAuth,
  requireData,
  startOAuth,
  setButtonLoading,
} from "./auth.js";

const $ = (id) => document.getElementById(id);
function show(state) {
  for (const id of ["loading", "logged-out", "logged-in", "setup", "error"])
    $(id).classList.toggle("hidden", id !== state);
}
function showError(error) {
  $("error-message").textContent = error.message;
  show("error");
}

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", () =>
    navigator.clipboard.writeText($(button.dataset.copy).textContent),
  );
}

async function main() {
  try {
    const config = window.AUTHRIM_CONFIG;
    if (
      !config?.issuer ||
      !config.clientId ||
      config.issuer === "https://your-tenant.authrim.com" ||
      config.clientId === "your-client-id"
    ) {
      $("callback-url").textContent = new URL(
        "callback.html",
        location.href,
      ).href;
      $("origin-url").textContent = location.origin;
      show("setup");
      return;
    }
    const auth = await initializeAuth();
    // Register before checking the session; logged-out and error paths still need working buttons.
    $("sso-login-btn").addEventListener("click", async () => {
      setButtonLoading($("sso-login-btn"), true);
      try {
        await startOAuth(auth);
      } catch (error) {
        showError(error);
      } finally {
        setButtonLoading($("sso-login-btn"), false);
      }
    });
    $("logout-btn").addEventListener("click", async () => {
      setButtonLoading($("logout-btn"), true);
      try {
        requireData(await auth.signOut());
        // Avoid immediately signing back in through the IdP's existing SSO cookie.
        sessionStorage.setItem("sso_attempted", "true");
        show("logged-out");
      } catch (error) {
        showError(error);
      } finally {
        setButtonLoading($("logout-btn"), false);
      }
    });
    const params = new URLSearchParams(location.search);
    if (params.has("sso_error")) {
      history.replaceState({}, "", location.pathname);
      if (params.get("sso_error") === "login_required") {
        show("logged-out");
        return;
      }
      throw new Error(
        params.get("sso_error_description") ?? params.get("sso_error"),
      );
    }
    const data = requireData(await auth.session.get());
    if (data?.user) {
      const { user, session } = data;
      $("user-name").textContent = user.name || "User";
      $("user-email").textContent = user.email || "-";
      $("user-avatar").textContent = (user.name || user.email || "?")
        .charAt(0)
        .toUpperCase();
      $("session-id").textContent = session?.id || "-";
      $("session-expires").textContent = session?.expiresAt
        ? new Date(session.expiresAt).toLocaleString()
        : "-";
      show("logged-in");
      return;
    }
    if (config.enableSSO === true && !sessionStorage.getItem("sso_attempted")) {
      sessionStorage.setItem("sso_attempted", "true");
      await auth.oauth.trySilentLogin({
        onLoginRequired: "return",
        returnTo: location.href,
      });
      return;
    }
    show("logged-out");
  } catch (error) {
    showError(error);
  }
}
main();
