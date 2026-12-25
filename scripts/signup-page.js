// scripts/signup-page.js - Registration + post-signup "Check Your Email" flow
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError } from "./helpers.js";
import { nameError, phoneError, emailError, dobCheck, bindDigitsOnly, bindDobMask } from "./account-validation.js?v=2";
import { api, redirectIfSignedIn } from "./api.js?v=17";
import { showToast } from "./toast.js?v=5";

bindPasswordToggles();

redirectIfSignedIn();
window.addEventListener('pageshow', (e) => { if (e.persisted) redirectIfSignedIn(); });

const signupIntent = new URLSearchParams(window.location.search).get('intent') === 'booking' ? 'booking' : '';
const signInLink = document.querySelector('#signup-panel .auth-switch-text a.btn-link');
if (signInLink) signInLink.href = signupIntent ? './login?intent=booking' : './login';
const verificationSignInLink = document.querySelector('#check-email-panel .auth-switch-text a.btn-link');
if (verificationSignInLink) verificationSignInLink.href = signupIntent ? './login?intent=booking' : './login';

const form = document.getElementById("signup-form");
const signupPanel = document.getElementById('signup-panel');
const checkPanel = document.getElementById('check-email-panel');
const checkEmailEl = document.getElementById('check-email-address');
const checkAlert = document.getElementById('check-email-alert');
const resendBtn = document.getElementById('btn-resend-verification');

// Field rules (shared with the server): masks stop bad characters while
// typing or pasting, and each field is checked when the user leaves it.
const FIELD_RULES = {
  'signup-fullname': (v) => nameError(v, 'Full name', 100),
  'signup-email': (v) => emailError(v),
  'signup-phone': (v) => phoneError(v, 'Phone number'),
  'signup-emergency-person': (v) => nameError(v, 'Emergency contact person', 150),
  'signup-emergency-phone': (v) => phoneError(v, 'Emergency contact number'),
  'signup-dob': (v) => dobCheck(v).error,
};
// Server field names -> input ids, for errors the server reports.
const SERVER_FIELDS = {
  full_name: 'signup-fullname', email: 'signup-email', phone_number: 'signup-phone',
  emergency_contact: 'signup-emergency-person', emergency_contact_phone: 'signup-emergency-phone',
  home_address: 'signup-address', date_of_birth: 'signup-dob', password: 'signup-password',
  privacy_policy_accepted: 'signup-privacy-consent',
};
bindDigitsOnly(document.getElementById('signup-phone'), 11);
bindDigitsOnly(document.getElementById('signup-emergency-phone'), 11);
bindDobMask(document.getElementById('signup-dob'));
Object.entries(FIELD_RULES).forEach(([id, rule]) => {
  const input = document.getElementById(id);
  const check = () => {
    const message = input.value.trim() ? rule(input.value) : '';
    showFieldError(id, message);
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
  };
  input?.addEventListener('blur', check);
  // Once a field shows an error, re-check as the user fixes it.
  input?.addEventListener('input', () => { if (input.getAttribute('aria-invalid') === 'true') check(); });
});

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
    checkAlert.className = 'alert alert-info';
    checkAlert.textContent = 'If registration can be completed and email delivery succeeds, a verification link will be sent. Check your inbox and Spam/Junk folder. If it does not arrive, use Resend Verification Email below.';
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
        checkAlert.className = 'alert alert-info';
        checkAlert.textContent = result.message || 'If this address belongs to an unverified patient account and email delivery succeeds, a new link will be sent. Check your inbox and Spam/Junk folder.';
        checkAlert.classList.remove('hidden');
      }
      showToast('Verification request processed. Check your inbox and Spam/Junk folder.');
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
    const phone = document.getElementById("signup-phone").value.trim();
    const emergencyContact = document.getElementById("signup-emergency-person").value.trim();
    const emergencyPhone = document.getElementById("signup-emergency-phone").value.trim();
    const address = document.getElementById("signup-address").value.trim();
    const dateOfBirth = document.getElementById("signup-dob").value.trim();
    const privacyConsent = document.getElementById('signup-privacy-consent');
    const password = document.getElementById("signup-password").value.trim();
    const confirmPassword = document.getElementById("signup-confirm-password").value.trim();

    let valid = true;
    Object.entries(FIELD_RULES).forEach(([id, rule]) => {
      const input = document.getElementById(id);
      const message = rule(input?.value || '');
      input?.setAttribute('aria-invalid', message ? 'true' : 'false');
      if (message) { showFieldError(id, message); valid = false; }
    });
    if (address.length < 5 || address.length > 255 || /[\x00-\x1F\x7F]/.test(address)) {
      showFieldError("signup-address", "Enter a complete address (5 to 255 characters)."); valid = false;
    }
    if (!privacyConsent?.checked) {
      showFieldError('signup-privacy-consent', 'You must agree to the Terms of Service and Privacy Policy to create an account.');
      valid = false;
    }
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
      const res = await api.post("signup.php", {
        fullName: fullname,
        email,
        password,
        phone_number: phone,
        emergency_contact: emergencyContact,
        emergency_contact_phone: emergencyPhone,
        home_address: address,
        date_of_birth: dateOfBirth,
        privacy_policy_accepted: Boolean(privacyConsent.checked),
      });

      if (res.success) {
        // Stay on this page: show Check Your Email (do not bounce to login).
        const returnedEmail = res.data?.email || email;
        showCheckEmail(returnedEmail);
        showToast('Registration received. Check your inbox and Spam/Junk folder for next steps.');
      } else {
        // Show each server-reported field error under its field.
        const fields = res.data?.fields && typeof res.data.fields === 'object' ? res.data.fields : {};
        Object.entries(fields).forEach(([field, message]) => {
          const id = SERVER_FIELDS[field];
          if (id) { showFieldError(id, String(message)); document.getElementById(id)?.setAttribute('aria-invalid', 'true'); }
        });
        setAuthAlert(Object.keys(fields).length ? 'Please fix the highlighted fields.' : (res.message || "Failed to create account."), "danger");
      }
    } catch (err) {
      console.error("Signup error:", err);
      setAuthAlert("Failed to connect to the backend server.", "danger");
    }
  });
}

import { loadClinicInfo } from './clinic-info.js?v=6';
loadClinicInfo();
