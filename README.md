# Authrim Web SDK Example

A Vanilla JavaScript example for **@authrim/web 0.2.2** (Core 0.2.5). The SDK is loaded from a pinned CDN URL. Expired saved Flow interactions are cleared on reload, then this example explicitly starts the RP's assigned login Flow. There is no application build step.

## Quick start

```sh
cp config.example.js config.js
npm run dev
```

Set the public issuer and client ID in `config.js`:

```js
window.AUTHRIM_CONFIG = {
  issuer: "https://your-tenant.authrim.com",
  clientId: "your-client-id",
  profile: "token",
  scopes: ["openid", "profile", "email"],
  storage: { storage: "sessionStorage" },
};
```

Open the local URL printed by the server. Register its exact `callback.html` URL and origin in Authrim. The default callback is resolved relative to the current page, so deployments under a path such as `/demo/` also work.

This UserInfo example explicitly requests the issuer as its access-token resource from authorization start. Set `resource` or `audience` in `config.js` when targeting an API instead; that configured target is preserved.

Use a public browser client with DPoP enabled. Do not add a client secret. PKCE S256, state, nonce, and DPoP proofs/keys are managed by the SDK; no manual nonce or verifier is needed. Every page uses `js/auth.js` so scopes, API resources and storage remain consistent.

This multiple-page example explicitly uses sessionStorage to retain the token session across login, callback, home, profile and reload. SDK applications otherwise default to memory. DPoP CryptoKeys remain non-extractable in IndexedDB. This is a token-profile example: Cookie sessions and FAPI require a confidential backend and the corresponding SDK/backend integration.

## Login methods and the current service Flow

Enable Login Runtime and publish/assign the login and registration Flows in the Admin Console. This example reads the current `/api/v1/login/interactions/*` contract through `auth.flow`; it does not use the legacy `/api/flow/*` engine or the old tenant-wide authentication-method list.

- Simple authentication-only Flows offer their configured Passkey, email-code and provider methods.
- Passkey signup explicitly loads the separate registration Flow before requesting credentials.
- Email-code attempts resume after reload. If verification succeeded but token exchange failed, **Complete Sign In** retries the exchange without resubmitting the OTP. Reloading resumes a completed Flow and returns to the home page when exchange recovery succeeds. **Change Email Address** clears the old pending attempt and starts a new Flow.
- The fixed form delegates multiple screens, consent, custom fields and Human Verification to **Continue with Authrim**. This starts the hosted authorization entry point. `redirectUri` is the OAuth callback, not the page shown after login.

The server still enforces the service policy. This example does not automatically accept consent or submit fields it cannot render. For a custom multi-screen token or Cookie UI, use the [SDK service-flow example](https://github.com/authrim/js-web/tree/main/examples/service-flow) with its same-origin backend proxy.

Social redirects use `auth.social.handleCallback()` for both `code` and the default SSO `handoff_token`. Provider state and PKCE are SDK-managed; provider scopes are configured on Authrim. Application scopes belong in the shared top-level configuration. The callback page also forwards Social popup state/artifacts to the originating SDK window. OAuth popup/iframe callback pages are outside this redirect-based example.

## Session and errors

The SDK returns `{ data, error }`. An object returned by `session.isAuthenticated()` is not a boolean: read `data` after checking `error`. The shared `requireData` helper does that and keeps structured error details.

`session.get()` uses standard UserInfo with the shared DPoP transport. Its user ID is the authenticated `sub`, including pairwise subjects. The normalized user exposes `emailVerified`; a token session has no managed session ID. User creation time is shown only if supplied by the server.

Session outages and errors returned by `signOut()` are displayed as errors. In token mode, server logout notification is best effort: successful local cleanup does not guarantee that the IdP cookie or other sessions were revoked. Top-level silent SSO can be enabled with `enableSSO: true`; it is off by default. Signing out suppresses another automatic SSO attempt so the existing IdP cookie cannot immediately sign the user back in.

For APIs, add `resource`/`allowedOrigins` to the shared configuration and use `auth.fetch()`. If an API-targeted token needs exchanging for UserInfo, allow the issuer's UserInfo resource in the client's token exchange policy. Authorization snapshots (`auth.authorization.get()`) are for display; services must validate tokens/DPoP and enforce RBAC/ABAC/ReBAC through the configured Check contract.

## Pages

| File                | Purpose                                                                                |
| ------------------- | -------------------------------------------------------------------------------------- |
| `index.html`        | Session/user information, SSO authorization, sign-out, setup URLs                      |
| `login.html`        | Published Flow methods, Passkey/signup, email-code recovery, Social redirects          |
| `callback.html`     | Silent SSO, OAuth and Social callback completion                                       |
| `profile.html`      | UserInfo and normalized session details                                                |
| `js/auth.js`        | Shared SDK configuration, result handling, callback routing and fixed-form eligibility |
| `config.example.js` | Public configuration template                                                          |

`config.js` is application-owned. Update it for your tenant; issuer/client IDs are public settings. SDK 0.2.2 and the matching server contract must be available before deploying this example.

## Diagnostic logging

Set `diagnostic.enabled: true` in `config.js`. The shared initializer attaches the diagnostic logger to the SDK. Inspect or download logs with:

```js
window.AUTHRIM_DIAGNOSTIC_LOGGER?.getLogs();
window.AUTHRIM_DIAGNOSTIC_LOGGER?.downloadLogs();
```

## Verification

```sh
npm test
```

The dependency-free Node tests cover shared configuration, result/error handling and service Flow method visibility. For browser regressions, build the sibling `js-web` checkout and use the Playwright installation from the sibling Authrim repository:

```sh
npm run test:browser
```

`AUTHRIM_WEB_BUNDLE` and `PLAYWRIGHT_MODULE` can override those two local file paths. Chromium must already be installed for that Playwright installation. This adds no application runtime dependency or build requirement.

The browser tests load the real SDK and real example pages; the authentication server responses are local fixtures. They cover callback → home → profile navigation, reload, wrong OTP/retry, token-exchange recovery, Social redirect/popup code/handoff, logout and UserInfo failures, hosted delegation, and Passkey signup/login through a virtual WebAuthn authenticator. They do not contact a live Authrim tenant or external IdP.

## Deployment

Serve this directory as static assets, preserving its HTML files, `js/`, CSS and public `config.js`. HTTPS is required outside localhost for WebAuthn and DPoP storage. The existing `npm run deploy` command uses the repository's Wrangler configuration; deploying and configuring a backend are separate operations.

## License

Apache 2.0
