// scripts/signup-page.js - Registration + post-signup "Check Your Email" flow
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError, validateEmail } from "./helpers.js";
import { api, redirectIfSignedIn } from "./api.js?v=12";
import { showToast } from "./toast.js";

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
    const validPhone = (value) => /^\+?[0-9 ()\-\.]{7,20}$/.test(value)
      && value.replace(/\D/g, '').length >= 7 && value.replace(/\D/g, '').length <= 15;
    if (!fullname) { showFieldError("signup-fullname", "Full name is required."); valid = false; }
    if (!validateEmail(email)) { showFieldError("signup-email", "Valid email address is required."); valid = false; }
    if (!validPhone(phone)) { showFieldError("signup-phone", "Enter a valid phone number."); valid = false; }
    if (emergencyContact.length < 2 || emergencyContact.length > 150 || /[\x00-\x1F\x7F]/.test(emergencyContact)) {
      showFieldError("signup-emergency-person", "Enter an emergency contact name (2 to 150 characters)."); valid = false;
    }
    if (!validPhone(emergencyPhone)) { showFieldError("signup-emergency-phone", "Enter a valid emergency contact phone number."); valid = false; }
    if (address.length < 5 || address.length > 255 || /[\x00-\x1F\x7F]/.test(address)) {
      showFieldError("signup-address", "Enter a complete address (5 to 255 characters)."); valid = false;
    }
    const today = new Date();
    const todayText = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    const parsedDob = /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) ? new Date(dateOfBirth + 'T00:00:00') : null;
    const normalizedDob = parsedDob && !Number.isNaN(parsedDob.getTime())
      ? [parsedDob.getFullYear(), String(parsedDob.getMonth() + 1).padStart(2, '0'), String(parsedDob.getDate()).padStart(2, '0')].join('-')
      : '';
    if (!normalizedDob || normalizedDob !== dateOfBirth || dateOfBirth > todayText) {
      showFieldError("signup-dob", "Enter a valid date of birth that is not in the future."); valid = false;
    }
    if (!privacyConsent?.checked) {
      showFieldError('signup-privacy-consent', 'You must agree to the Privacy Policy to create an account.');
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
        setAuthAlert(res.message || "Failed to create account.", "danger");
      }
    } catch (err) {
      console.error("Signup error:", err);
      setAuthAlert("Failed to connect to the backend server.", "danger");
    }
  });
}

import { loadClinicInfo } from './clinic-info.js?v=3';
loadClinicInfo();
