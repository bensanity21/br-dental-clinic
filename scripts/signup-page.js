// scripts/signup-page.js - Registration using the new API client (forces patient role)
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError, validateEmail } from "./helpers.js";
import { api, redirectIfSignedIn } from "./api.js";
import { showToast } from "./toast.js";

bindPasswordToggles();

redirectIfSignedIn();
window.addEventListener('pageshow', (e) => { if (e.persisted) redirectIfSignedIn(); });

// Keep only the supported booking intent when a guest switches between auth screens.
const signupIntent = new URLSearchParams(window.location.search).get('intent') === 'booking' ? 'booking' : '';
const signInLink = document.querySelector('.auth-switch-text a.btn-link');
if (signInLink) signInLink.href = signupIntent ? './login.html?intent=booking' : './login.html';

const form = document.getElementById("signup-form");
if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    setAuthAlert("Creating your account...", "info");

    const fullname = document.getElementById("signup-fullname").value.trim();
    const email = document.getElementById("signup-email").value.trim();
    const password = document.getElementById("signup-password").value.trim();
    const confirmPassword = document.getElementById("signup-confirm-password").value.trim();

    let valid = true;
    if (!fullname) { showFieldError("signup-fullname", "Full name is required."); valid = false; }
    if (!validateEmail(email)) { showFieldError("signup-email", "Valid email address is required."); valid = false; }
    const passwordBytes = new TextEncoder().encode(password).length;
    if (passwordBytes < 12) { showFieldError("signup-password", "Use at least 12 bytes."); valid = false; }
    if (passwordBytes > 72) { showFieldError("signup-password", "Password must not exceed 72 bytes."); valid = false; }
    if (password !== confirmPassword) { showFieldError("signup-confirm-password", "Passwords do not match."); valid = false; }
    if (!valid) { setAuthAlert("Please fix the highlighted fields.", "danger"); return; }

    try {
      const res = await api.post("signup.php", { fullName: fullname, email, password });

      if (res.success) {
        showToast(res.message || "Request received. Sign in or use password recovery if you already have an account.");
        form.reset();
        const intent = new URLSearchParams(window.location.search).get('intent');
        const loginPath = intent === 'booking' ? './login.html?intent=booking' : './login.html';
        window.location.assign(new URL(loginPath, document.baseURI).href);
      } else {
        setAuthAlert(res.message || "Failed to create account.", "danger");
      }
    } catch (err) {
      console.error("Signup error:", err);
      setAuthAlert("Failed to connect to the backend server.", "danger");
    }
  });
}

document.getElementById("btn-oauth-google")?.addEventListener("click", () => {
  setAuthAlert("Google Auth requires backend configuration.", "danger");
});
document.getElementById("btn-oauth-facebook")?.addEventListener("click", () => {
  setAuthAlert("Facebook Auth requires backend OAuth setup.", "danger");
});
document.getElementById("btn-forgot-password")?.addEventListener("click", () => {
  setAuthAlert("Password recovery emails require an SMTP backend.", "danger");
});

// Clinic address under the sign-up panel comes from the database.
import { loadClinicInfo } from './clinic-info.js?v=2';
loadClinicInfo();
