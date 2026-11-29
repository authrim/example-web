import {
  initializeAuth,
  requireData,
  callbackKind,
  clearCallbackKind,
} from "./auth.js";

const show = (state, message) => {
  for (const name of ["loading", "success", "error"])
    document.getElementById(name).classList.toggle("hidden", name !== state);
  if (message) document.getElementById("error-message").textContent = message;
};

async function main() {
  try {
    const params = new URLSearchParams(location.search);
    if (
      ["code", "handoff_token", "state", "error"].some(
        (key) => params.getAll(key).length > 1,
      ) ||
      ["code", "handoff_token", "error"].filter((key) => params.has(key))
        .length > 1
    )
      throw new Error(
        "Ambiguous authentication response. Please sign in again.",
      );
    if (
      !params.get("state") ||
      !["code", "handoff_token", "error"].some((key) => params.has(key))
    )
      throw new Error(
        "No complete authentication response was found. Please sign in again.",
      );

    // The parent SDK validates the actual popup, origin and saved state, then closes the popup.
    if (window.opener) {
      window.opener.postMessage(
        {
          type: "authrim:social:callback",
          code: params.get("code") ?? undefined,
          handoff_token: params.get("handoff_token") ?? undefined,
          state: params.get("state"),
          error: params.get("error") ?? undefined,
          error_description: params.get("error_description") ?? undefined,
        },
        location.origin,
      );
      return;
    }

    const auth = await initializeAuth();
    const silent = await auth.oauth.handleSilentCallback();
    if (silent.error !== "not_silent_login") {
      // A recognized top-level silent attempt performs its own redirect.
      if (silent.status === "error")
        show("error", silent.errorDescription ?? silent.error);
      return;
    }
    try {
      // Social handles both code and the default SSO handoff token using the same saved state.
      if (callbackKind() === "social")
        requireData(await auth.social.handleCallback());
      else requireData(await auth.handleCallback());
    } finally {
      clearCallbackKind();
    }
    history.replaceState(null, "", location.pathname);
    show("success");
    location.replace(new URL("index.html", location.href));
  } catch (error) {
    history.replaceState(null, "", location.pathname);
    show("error", error.message);
  }
}
main();
