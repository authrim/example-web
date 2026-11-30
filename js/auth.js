// Shared configuration is important in a multiple-page application: every page must use the
// same scopes, DPoP key namespace and token storage, including the callback page.
export function sdkOptions(config, pageUrl) {
  if (
    !config?.issuer ||
    !config.clientId ||
    config.issuer === "https://your-tenant.authrim.com" ||
    config.clientId === "your-client-id"
  ) {
    throw new Error("Please configure issuer and clientId in config.js");
  }
  const { diagnostic, enableSSO, tenantDiscovery, ...options } = config;
  if (options.profile && options.profile !== "token") {
    throw new Error(
      "This static example uses the token profile. Cookie sessions require a backend.",
    );
  }
  const scopes =
    typeof options.scopes === "string"
      ? options.scopes.split(/\s+/).filter(Boolean)
      : (options.scopes ?? ["openid", "profile", "email"]);
  return {
    ...options,
    profile: "token",
    // This example reads UserInfo. Bind its access token target at authorization start,
    // while preserving explicitly configured API resource/audience settings.
    resource:
      options.resource ??
      (options.audience === undefined
        ? options.issuer.replace(/\/+$/, "")
        : undefined),
    redirectUri: options.redirectUri ?? new URL("callback.html", pageUrl).href,
    silentLoginRedirectUri:
      options.silentLoginRedirectUri ?? new URL("callback.html", pageUrl).href,
    scopes,
    // Explicit opt-in: this sample navigates between separate HTML pages and supports reload.
    storage: options.storage ?? { storage: "sessionStorage" },
  };
}

export function requireData(result) {
  if (result.error)
    throw Object.assign(new Error(result.error.message), result.error);
  return result.data;
}

let authPromise;
export function initializeAuth() {
  authPromise ??= (async () => {
    const options = sdkOptions(window.AUTHRIM_CONFIG, window.location.href);
    const auth = await window.AuthrimWeb.createAuthrim(options);
    const diagnostic = window.AUTHRIM_CONFIG.diagnostic;
    if (diagnostic?.enabled) {
      const logger = window.AuthrimWeb.createDiagnosticLogger({
        ...diagnostic,
        clientId: options.clientId,
        serverUrl: diagnostic.serverUrl ?? options.issuer,
      });
      auth.setDiagnosticLogger(logger);
      window.AUTHRIM_DIAGNOSTIC_LOGGER = logger;
    }
    return auth;
  })();
  return authPromise;
}

function callbackKey() {
  const options = sdkOptions(window.AUTHRIM_CONFIG, window.location.href);
  return (
    "authrim-example:callback:" +
    encodeURIComponent(options.issuer) +
    ":" +
    encodeURIComponent(options.clientId)
  );
}
export function callbackKind() {
  return sessionStorage.getItem(callbackKey());
}
export function clearCallbackKind() {
  sessionStorage.removeItem(callbackKey());
}
export async function startOAuth(auth) {
  sessionStorage.setItem(callbackKey(), "oauth");
  try {
    requireData(await auth.signIn.redirect());
  } catch (error) {
    clearCallbackKind();
    throw error;
  }
}
export async function startSocial(auth, provider) {
  sessionStorage.setItem(callbackKey(), "social");
  try {
    // This navigation API returns void and throws on failure.
    await auth.social.loginWithRedirect(provider, {
      redirectUri: sdkOptions(window.AUTHRIM_CONFIG, window.location.href)
        .redirectUri,
    });
  } catch (error) {
    clearCallbackKind();
    throw error;
  }
}

export function setButtonLoading(button, loading) {
  button.disabled = loading;
  button.querySelector(".btn-text")?.classList.toggle("hidden", loading);
  button.querySelector(".btn-spinner")?.classList.toggle("hidden", !loading);
}

// Read the currently published service contract, not the old tenant-wide method list. This
// fixed-form example delegates screens it cannot render to the hosted authorization flow.
export function loginMethods(view, kind = "login") {
  const empty = { passkey: false, email: false, providers: [], hosted: true };
  const step = view?.step;
  if (
    !step ||
    view.completed ||
    view.interaction.state !== "active" ||
    ![
      kind === "registration"
        ? "registration_method_selector"
        : "authentication_method_selector",
      "screen",
    ].includes(step.component) ||
    view.contract.flow_kind !== kind
  )
    return empty;
  const handles = step.config?.output_handles;
  if (!Array.isArray(handles) || !handles.length) return empty;
  if (
    view.contract.ui.steps.some(
      (s) => s.render && s.id !== step.id && s.component !== "completion",
    ) ||
    step.content?.consent_policy?.items?.length
  )
    return empty;
  let fields = [];
  if (step.component === "screen") {
    const visible = (condition) =>
      !condition ||
      condition.mode === "always" ||
      (condition.mode === "feature_enabled" &&
        handles.includes(condition.feature));
    let row = true;
    fields = (step.config?.screen?.fields ?? []).filter((field) => {
      if (field.block_type === "layout_row") {
        row = visible(field.display_condition);
        return false;
      }
      return row && visible(field.display_condition);
    });
    if (
      fields.some(
        (f) =>
          !["auth_widget", "heading", "text", "divider"].includes(f.block_type),
      )
    )
      return empty;
  }
  const offers = (method) =>
    handles.includes(method) &&
    (step.component !== "screen" ||
      fields.some(
        (f) =>
          f.block_type === "auth_widget" &&
          (f.auth_method ?? "passkey") === method,
      ));
  const reserved = [
    "passkey",
    "mail_otp",
    "mail_otp_totp",
    "totp",
    "directory_password",
    "guest",
    "external_idp",
    "external",
    "ext_idp",
  ];
  const providers = handles
    .filter(
      (handle) => typeof handle === "string" && !reserved.includes(handle),
    )
    .map((handle) =>
      handle.replace(/^(?:external_idp|external|oidc|oauth2)[:_]/, ""),
    )
    .filter(
      (provider) =>
        provider &&
        (step.component !== "screen" ||
          fields.some(
            (f) =>
              f.block_type === "auth_widget" &&
              [provider, "external_idp"].includes(f.auth_method),
          )),
    );
  const passkey = offers("passkey"),
    email = offers("mail_otp");
  return {
    passkey,
    email,
    providers: [...new Set(providers)],
    hosted: !passkey && !email && !providers.length,
  };
}
