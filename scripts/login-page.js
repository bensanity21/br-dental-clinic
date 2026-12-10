// scripts/login-page.js - Sign-in + structured unverified-email warning UX
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError, validateEmail } from "./helpers.js";
import { api, redirectIfSignedIn, setCsrfToken } from "./api.js?v=12";
import { showToast } from "./toast.js";
import { readPendingBooking } from './booking-intent.js?v=3';

bindPasswordToggles();

redirectIfSignedIn();
window.addEventListener('pageshow', (e) => { if (e.persisted) redirectIfSignedIn(); });

if (new URLSearchParams(window.location.search).get('intent') === 'booking') {
  const signupLink = document.querySelector('a[href="signup"]');
  if (signupLink) signupLink.href = 'signup?intent=booking';
}

const form = document.getElementById("signin-form");
const mfaPanel = document.getElementById('mfa-panel');
const mfaEnrollment = document.getElementById('mfa-enrollment');
const mfaCodeForm = document.getElementById('mfa-code-form');
const mfaRecoveryPanel = document.getElementById('mfa-recovery-panel');
const mfaCodeInput = document.getElementById('mfa-code');
const verifyWarning = document.getElementById('verify-warning');
const verifySuccess = document.getElementById('verify-warning-success');
const resendVerifyBtn = document.getElementById('btn-login-resend-verify');

function hideVerifyWarning() {
  verifyWarning?.classList.add('hidden');
  verifySuccess?.classList.add('hidden');
  if (resendVerifyBtn) {
    resendVerifyBtn.disabled = false;
    resendVerifyBtn.textContent = 'Resend verification email';
  }
}

function showVerifyWarning() {
  verifyWarning?.classList.remove('hidden');
  verifySuccess?.classList.add('hidden');
  // Keep the default login view minimal: hide the old bottom resend link.
  document.querySelectorAll('.auth-switch-text a[href="verify-email"]').forEach((el) => {
    const p = el.closest('p');
    if (p) p.classList.add('hidden');
  });
}

function redirectAfterLogin(data) {
  showToast("Welcome back, " + (data.name || 'there') + "!");
  const wantsBooking = new URLSearchParams(window.location.search).get('intent') === 'booking'
    || Boolean(readPendingBooking());
  const redirectUrl = data.role !== "patient"
    ? new URL("./admin", document.baseURI).href
    : new URL(wantsBooking ? "./patient?view=book&complete_booking=1" : "./patient", document.baseURI).href;
  window.location.replace(redirectUrl);
}

async function startMfaFlow(result) {
  setCsrfToken(result.data.csrf_token);
  form?.classList.add('hidden');
  mfaPanel?.classList.remove('hidden');
  if (mfaCodeInput) {
    mfaCodeInput.value = '';
    mfaCodeInput.inputMode = 'text';
    mfaCodeInput.maxLength = 19;
    mfaCodeInput.placeholder = 'XXXX-XXXX-XXXX-XXXX';
  }

  if (result.data.mfa_enrollment_required) {
    const setup = await api.post('auth/mfa.php', { action: 'begin-enrollment' });
    if (!setup?.success) {
      setAuthAlert(setup?.message || 'Staff account setup is temporarily unavailable.', 'danger');
      return;
    }
    document.getElementById('mfa-secret').textContent = setup.data.secret;
    document.getElementById('mfa-account').textContent = setup.data.account;
    mfaEnrollment?.classList.remove('hidden');
    setAuthAlert('Add this setup key to an authenticator app, then enter its six-digit code.', 'info');
  } else {
    setAuthAlert('Enter the current code from your authenticator app. A recovery code also works once.', 'info');
  }
}

mfaCodeInput?.addEventListener('input', () => {
  const raw = mfaCodeInput.value.replace(/[^0-9a-f]/gi, '').toUpperCase().slice(0, 16);
  const groups = raw.match(/.{1,4}/g) || [];
  mfaCodeInput.value = groups.join('-');
});

document.getElementById('mfa-copy-secret')?.addEventListener('click', async () => {
  const secret = document.getElementById('mfa-secret')?.textContent || '';
  try {
    await navigator.clipboard.writeText(secret);
    showToast('Setup key copied.');
  } catch {
    setAuthAlert('Copy is unavailable in this browser. Select and copy the setup key manually.', 'info');
  }
});

document.getElementById('mfa-finish')?.addEventListener('click', () => {
  window.location.replace(new URL('./admin', document.baseURI).href);
});

if (mfaCodeForm) {
  mfaCodeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = mfaCodeInput;
    const entered = input?.value.trim() || '';
    const code = entered.replace(/-/g, '');
    if (!code) {
      setAuthAlert('Enter your authenticator or recovery code.', 'danger');
      input?.focus();
      return;
    }
    const submit = mfaCodeForm.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      const result = await api.post('auth/mfa.php', { action: 'verify', code });
      if (!result?.success) {
        setAuthAlert(result?.message || 'That code could not be verified. Try again.', 'danger');
        if (input) { input.value = ''; input.focus(); }
        return;
      }
      setCsrfToken(result.data.csrf_token);
      if (Array.isArray(result.data.recovery_codes) && result.data.recovery_codes.length) {
        const list = document.getElementById('mfa-recovery-codes');
        list.replaceChildren(...result.data.recovery_codes.map((codeText) => {
          const item = document.createElement('li');
          item.textContent = codeText;
          return item;
        }));
        mfaCodeForm.classList.add('hidden');
        mfaRecoveryPanel?.classList.remove('hidden');
        setAuthAlert('MFA is enabled. Save each recovery code somewhere private.', 'success');
        return;
      }
      if (result.data?.recovery_low || result.data?.recovery_used_this_sign_in) {
        const remaining = Number(result.data?.recovery_remaining);
        showToast(
          Number.isFinite(remaining)
            ? `Recovery codes remaining: ${remaining}. Regenerate from Settings when low.`
            : 'Recovery codes are low. Regenerate from Settings soon.',
          'error',
        );
      }
      redirectAfterLogin(result.data);
    } catch {
      setAuthAlert('Sign-in is temporarily unavailable. Please try again.', 'danger');
    } finally {
      if (submit) submit.disabled = false;
    }
  });
}

resendVerifyBtn?.addEventListener('click', async () => {
  const email = document.getElementById('signin-email')?.value.trim() || '';
  if (!validateEmail(email)) {
    showFieldError('signin-email', 'Enter your email address first, then resend.');
    document.getElementById('signin-email')?.focus();
    return;
  }
  resendVerifyBtn.disabled = true;
  resendVerifyBtn.textContent = 'Sending…';
  try {
    const result = await api.post('auth/resend-verification.php', { email });
    if (result?.success) {
      if (verifySuccess) {
        verifySuccess.classList.remove('hidden');
        verifySuccess.textContent = result.message || 'If this address belongs to an unverified patient account and delivery succeeds, a verification link will be sent. Check your inbox and Spam/Junk folder.';
      }
      showToast('Request processed. Check your inbox and Spam/Junk folder.');
      // Brief cooldown so users cannot spam resend
      let left = 60;
      const tick = () => {
        if (left <= 0) {
          resendVerifyBtn.disabled = false;
          resendVerifyBtn.textContent = 'Resend verification email';
          return;
        }
        resendVerifyBtn.textContent = `Resend available in ${left}s`;
        left -= 1;
        setTimeout(tick, 1000);
      };
      tick();
    } else {
      if (verifySuccess) {
        verifySuccess.classList.remove('hidden');
        verifySuccess.className = 'verify-warning__success verify-warning__success--error';
        verifySuccess.textContent = result?.message || 'Could not send the email. Please try again.';
      }
      resendVerifyBtn.disabled = false;
      resendVerifyBtn.textContent = 'Resend verification email';
    }
  } catch {
    showToast('Could not send the email. Please try again.', 'error');
    resendVerifyBtn.disabled = false;
    resendVerifyBtn.textContent = 'Resend verification email';
  }
});

if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    hideVerifyWarning();
    setAuthAlert("Authenticating with server...", "info");

    const email = document.getElementById("signin-email").value.trim();
    const password = document.getElementById("signin-password").value.trim();

    if (!validateEmail(email)) {
      showFieldError("signin-email", "Enter a valid email address.");
      return;
    }
    if (!password) {
      showFieldError("signin-password", "Password is required.");
      return;
    }

    try {
      const res = await api.post("login.php", { email, password });

      if (res && res.success) {
        setAuthAlert("", "info");
        document.getElementById('auth-alert')?.classList.add('hidden');
        if (res.data?.mfa_required || res.data?.mfa_enrollment_required) {
          await startMfaFlow(res);
        } else {
          setCsrfToken(res.data.csrf_token);
          redirectAfterLogin(res.data);
        }
      } else {
        const alertEl = document.getElementById('auth-alert');
        if (res?.data?.requires_email_verification) {
          // Structured amber warning instead of a plain red error line.
          alertEl?.classList.add('hidden');
          showVerifyWarning();
        } else {
          hideVerifyWarning();
          setAuthAlert(res && res.message ? res.message : "Invalid email or password.", "danger");
        }
      }
    } catch (err) {
      console.error("Login error:", err);
      setAuthAlert("Failed to connect to the backend server. " + (err.message || ""), "danger");
    }
  });
}

import { loadClinicInfo } from './clinic-info.js?v=3';
loadClinicInfo();
