// scripts/login-page.js - Login page using the new API client (PHP sessions + cookies)
import { bindPasswordToggles, clearFieldErrors, setAuthAlert, showFieldError, validateEmail } from "./helpers.js";
import { api, redirectIfSignedIn, setCsrfToken } from "./api.js?v=9";
import { showToast } from "./toast.js";

bindPasswordToggles();

redirectIfSignedIn();
window.addEventListener('pageshow', (e) => { if (e.persisted) redirectIfSignedIn(); });

if (new URLSearchParams(window.location.search).get('intent') === 'booking') {
  const signupLink = document.querySelector('a[href="signup.html"]');
  if (signupLink) signupLink.href = 'signup.html?intent=booking';
}

const form = document.getElementById("signin-form");
const mfaPanel = document.getElementById('mfa-panel');
const mfaEnrollment = document.getElementById('mfa-enrollment');
const mfaCodeForm = document.getElementById('mfa-code-form');
const mfaRecoveryPanel = document.getElementById('mfa-recovery-panel');

function redirectAfterLogin(data) {
  showToast("Welcome back, " + (data.name || 'Administrator') + "!");
  const wantsBooking = new URLSearchParams(window.location.search).get('intent') === 'booking';
  const redirectUrl = data.role === "super-admin"
    ? new URL("./admin.html", document.baseURI).href
    : new URL(wantsBooking ? "./user.html#view-patient-services" : "./user.html", document.baseURI).href;
  window.location.replace(redirectUrl);
}

async function startMfaFlow(result) {
  setCsrfToken(result.data.csrf_token);
  form?.classList.add('hidden');
  mfaPanel?.classList.remove('hidden');

  if (result.data.mfa_enrollment_required) {
    const setup = await api.post('auth/mfa.php', { action: 'begin-enrollment' });
    if (!setup?.success) {
      setAuthAlert(setup?.message || 'Administrator setup is temporarily unavailable.', 'danger');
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
  window.location.replace(new URL('./admin.html', document.baseURI).href);
});

if (mfaCodeForm) {
  mfaCodeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('mfa-code');
    const code = input?.value.trim() || '';
    if (!code) {
      setAuthAlert('Enter an authenticator or recovery code.', 'danger');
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
        setAuthAlert('Administrator MFA is enabled. Save each recovery code somewhere private.', 'success');
        return;
      }
      // Signed in with TOTP; warn when recovery codes are nearly gone.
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

if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearFieldErrors(form);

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

    setAuthAlert("Authenticating with server...", "info");

    try {
      const res = await api.post("login.php", { email, password });

      if (res && res.success) {
        if (res.data?.mfa_required || res.data?.mfa_enrollment_required) {
          await startMfaFlow(res);
        } else {
          setCsrfToken(res.data.csrf_token);
          redirectAfterLogin(res.data);
        }
      } else {
        setAuthAlert(res && res.message ? res.message : "Invalid email or password.", "danger");
        if (res?.data?.requires_email_verification) {
          const alert = document.getElementById("auth-alert");
          if (alert && !alert.querySelector("a")) {
            const link = document.createElement("a");
            link.href = "verify-email.html";
            link.className = "btn-link";
            link.textContent = " Resend Verification";
            alert.append(document.createTextNode(" "), link);
          }
        }
      }
    } catch (err) {
      console.error("Login error:", err);
      setAuthAlert("Failed to connect to the backend server. " + (err.message || ""), "danger");
    }
  });
}

// Remember me and Google/Facebook sign-in are intentionally out of scope:
// no UI is rendered for them and no backend OAuth/session-persistence path exists.

import { loadClinicInfo } from './clinic-info.js?v=2';
loadClinicInfo();
