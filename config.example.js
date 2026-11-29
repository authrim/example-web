// Copy this file to config.js. These are public application settings, never client secrets.
window.AUTHRIM_CONFIG = {
  issuer: "https://your-tenant.authrim.com",
  clientId: "your-client-id",
  profile: "token",
  scopes: ["openid", "profile", "email"],

  // All pages share this policy. Memory-only storage is lost on an HTML page navigation.
  storage: { storage: "sessionStorage" },

  // redirectUri defaults to callback.html next to the current page (including a deployment subpath).
  // resource: 'https://api.example.com',
  // audience: 'https://api.example.com',
  // checkResource: 'https://auth.example.com',

  // Top-level prompt=none SSO is optional. The SSO button always starts hosted authorization.
  enableSSO: false,
  tenantDiscovery: {
    enabled: false,
    // commonEntryUrl: 'https://auth.example.com',
  },
  diagnostic: {
    enabled: false,
    collectLogs: true,
    maxLogs: 1000,
    sendToServer: false,
  },
};
