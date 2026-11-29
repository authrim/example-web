import { initializeAuth, requireData, setButtonLoading } from "./auth.js";
const $ = (id) => document.getElementById(id);
function showError(error) {
  for (const id of ["loading", "profile", "session-info", "actions"])
    $(id).classList.add("hidden");
  $("error-message").textContent = error.message;
  $("error").classList.remove("hidden");
}
const date = (value) => (value ? new Date(value).toLocaleString() : "-");
async function main() {
  try {
    const auth = await initializeAuth();
    const data = requireData(await auth.session.get());
    if (!data?.user) throw new Error("Authentication required.");
    const { user, session } = data;
    $("user-avatar").textContent = (user.name || user.email || "?")
      .charAt(0)
      .toUpperCase();
    $("user-name").textContent = user.name || "User";
    $("user-email").textContent = user.email || "-";
    $("user-id").textContent = user.id;
    $("user-email-detail").textContent = user.email || "-";
    $("user-display-name").textContent = user.name || user.nickname || "-";
    $("user-email-verified").textContent =
      user.emailVerified === true
        ? "Yes"
        : user.emailVerified === false
          ? "No"
          : "-";
    $("user-created-at").textContent = date(user.createdAt ?? user.created_at);
    $("session-id").textContent = session?.id || "-";
    $("session-expires").textContent = date(session?.expiresAt);
    $("loading").classList.add("hidden");
    for (const id of ["profile", "session-info", "actions"])
      $(id).classList.remove("hidden");
    $("logout-btn").addEventListener("click", async () => {
      setButtonLoading($("logout-btn"), true);
      try {
        requireData(await auth.signOut());
        sessionStorage.setItem("sso_attempted", "true");
        location.href = new URL("index.html", location.href).href;
      } catch (error) {
        showError(error);
      } finally {
        setButtonLoading($("logout-btn"), false);
      }
    });
  } catch (error) {
    showError(error);
  }
}
main();
