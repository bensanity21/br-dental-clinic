// scripts/signup-page.js - Registration + post-signup "Check Your Email" flow
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError, validateEmail } from "./helpers.js";
import { api, redirectIfSignedIn } from "./api.js?v=9";
import { showToast } from "./toast.js";

bindPasswordToggles();

redirectIfSignedIn();
window.addEventListener('pageshow', (e) => { if (e.persisted) redirectIfSignedIn(); });

const signupIntent = new URLSearchParams(window.location.search).get('intent') === 'booking' ? 'booking' : '';
const signInLink = document.querySelector('#signup-panel .auth-switch-text a.btn-link');
if (signInLink) signInLink.href = signupIntent ? './login.html?intent=booking' : './login.html';

const form = document.getElementById("signup-form");
const signupPanel = document.getElementById('signup-panel');
const checkPanel = document.getElementById('check-email-panel');
const checkEmailEl = document.getElementById('check-email-address');
const checkAlert = document.getElementById('check-email-alert');
const resendBtn = document.getElementById('btn-resend-verification');

let pendingEmail = '';
let cooldownTimer = null;

function startResendCooldown(seconds = 60) {
  if (!resendBtn) return;
  let left = Math.max(0, Number(seconds) || 60);
  clearInterval(cooldownTimer);
  const paint = () => {
    if (left <= 0) {
      resendBtn.disabled = false;
      resendBtn.textContent = 'Resend Verification Email';
      clearInterval(cooldownTimer);
      return;
    }
    resendBtn.disabled = true;
    resendBtn.textContent = `Resend available in ${left}s`;
    left -= 1;
  };
  paint();
  cooldownTimer = setInterval(paint, 1000);
}

function showCheckEmail(email) {
  pendingEmail = email || pendingEmail;
  if (checkEmailEl) checkEmailEl.textContent = pendingEmail || 'your email';
  signupPanel?.classList.add('hidden');
  checkPanel?.classList.remove('hidden');
  if (checkAlert) {
    checkAlert.className = 'alert alert-success';
    checkAlert.textContent = 'A verification link is on its way. Open it to activate your account.';
    checkAlert.classList.remove('hidden');
  }
  const title = document.getElementById('auth-title');
  if (title) title.textContent = 'Verify your email address';
  startResendCooldown(60);
  checkPanel?.querySelector('h1')?.focus?.();
}

async function resendVerification() {
  if (!pendingEmail || !resendBtn) return;
  resendBtn.disabled = true;
  resendBtn.textContent = 'Sending…';
  try {
    const result = await api.post('auth/resend-verification.php', { email: pendingEmail });
    if (result?.success) {
      if (checkAlert) {
        checkAlert.className = 'alert alert-success';
        checkAlert.textContent = 'A new verification link has been sent!';
        checkAlert.classList.remove('hidden');
      }
      showToast('A new verification link has been sent!');
      startResendCooldown(result.data?.cooldown_seconds || 60);
    } else {
      if (checkAlert) {
        checkAlert.className = 'alert alert-danger';
        checkAlert.textContent = result?.message || 'Could not resend the email. Please try again.';
        checkAlert.classList.remove('hidden');
      }
      showToast(result?.message || 'Could not resend the email.', 'error');
      resendBtn.disabled = false;
      resendBtn.textContent = 'Resend Verification Email';
    }
  } catch {
    if (checkAlert) {
      checkAlert.className = 'alert alert-danger';
      checkAlert.textContent = 'Could not resend the email. Please try again.';
      checkAlert.classList.remove('hidden');
    }
    resendBtn.disabled = false;
    resendBtn.textContent = 'Resend Verification Email';
  }
}

resendBtn?.addEventListener('click', resendVerification);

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
    if (passwordBytes < 12) { showFieldError("signup-password", "Use at least 12 characters."); valid = false; }
    if (passwordBytes > 72) { showFieldError("signup-password", "Password must not exceed 72 characters."); valid = false; }
    if (email && password.toLowerCase() === email.toLowerCase()) {
      showFieldError("signup-password", "Password must not be the same as your email address.");
      valid = false;
    }
    if (password !== confirmPassword) { showFieldError("signup-confirm-password", "Passwords do not match."); valid = false; }
    if (!valid) { setAuthAlert("Please fix the highlighted fields.", "danger"); return; }

    try {
      const res = await api.post("signup.php", { fullName: fullname, email, password });

      if (res.success) {
        // Stay on this page: show Check Your Email (do not bounce to login).
        const returnedEmail = res.data?.email || email;
        showCheckEmail(returnedEmail);
        showToast('Account created — check your email to verify.');
      } else {
        setAuthAlert(res.message || "Failed to create account.", "danger");
      }
    } catch (err) {
      console.error("Signup error:", err);
      setAuthAlert("Failed to connect to the backend server.", "danger");
    }
  });
}

import { loadClinicInfo } from './clinic-info.js?v=2';
loadClinicInfo();
