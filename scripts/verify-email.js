// scripts/verify-email.js - 3-state verification landing (loading / success / error)
import { api, setCsrfToken } from './api.js?v=17';
import { showToast } from './toast.js?v=5';
import { readPendingBookingForFlow } from './booking-intent.js?v=8';

const states = {
  loading: document.getElementById('verify-state-loading'),
  success: document.getElementById('verify-state-success'),
  error: document.getElementById('verify-state-error'),
  idle: document.getElementById('verify-state-idle'),
};

function showState(name) {
  Object.entries(states).forEach(([key, el]) => {
    if (!el) return;
    el.classList.toggle('hidden', key !== name);
  });
}

const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
const continueSignIn = document.getElementById('btn-continue-signin');
if (continueSignIn) readPendingBookingForFlow().then((pending) => {
  if (pending) continueSignIn.href = './login?intent=booking';
});

// Strip token from the address bar immediately.
if (token && window.history?.replaceState) {
  window.history.replaceState(null, '', window.location.pathname);
}

function wireResendForm(formId, inputId, statusId, buttonId) {
  const form = document.getElementById(formId);
  if (!form) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById(inputId);
    const status = document.getElementById(statusId);
    const button = document.getElementById(buttonId);
    const email = input?.value.trim() || '';
    if (!email || !input?.checkValidity()) {
      input?.focus();
      if (status) {
        status.className = 'alert alert-danger';
        status.textContent = 'Enter a valid email address.';
        status.classList.remove('hidden');
      }
      return;
    }
    if (button) button.disabled = true;
    if (button) button.textContent = 'Sending…';
    try {
      const result = await api.post('auth/resend-verification.php', { email });
      if (status) {
        status.className = `alert alert-${result?.success ? 'success' : 'danger'}`;
        status.textContent = result?.message || (result?.success
          ? 'A new verification link has been sent!'
          : 'Could not send the email. Please try again.');
        status.classList.remove('hidden');
      }
      if (result?.success) showToast('A new verification link has been sent!');
    } catch {
      if (status) {
        status.className = 'alert alert-danger';
        status.textContent = 'Could not send the email. Please try again.';
        status.classList.remove('hidden');
      }
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = 'Send a new verification link';
      }
    }
  });
}

wireResendForm('resend-verification-form', 'verification-email', 'verification-status', 'btn-send-new-link');
wireResendForm('resend-verification-form-idle', 'verification-email-idle', 'verification-status-idle', null);

function startCountdown(seconds = 5) {
  const el = document.getElementById('verify-countdown');
  const btn = document.getElementById('btn-continue-signin');
  if (!el || !btn) return;
  let left = seconds;
  const paint = () => {
    if (left <= 0) {
      window.location.replace(btn.href);
      return;
    }
    el.textContent = `Redirecting to sign in in ${left}…`;
    left -= 1;
    setTimeout(paint, 1000);
  };
  paint();
}

if (token) {
  showState('loading');
  api.post('auth/verify-email.php', { token }).then((result) => {
    if (result?.success) {
      if (result.data?.csrf_token) setCsrfToken(result.data.csrf_token);
      showState('success');
      const alert = document.getElementById('verify-success-alert');
      if (alert) {
        alert.textContent = 'Your BR Dental Clinic patient account is now active.';
        alert.classList.remove('hidden');
      }
      // Optional auto-redirect (5s) — button still works immediately.
      startCountdown(5);
    } else {
      showState('error');
      const title = document.getElementById('verify-error-title');
      const message = document.getElementById('verify-error-message');
      const state = result?.data?.state;
      if (state === 'already_verified') {
        if (title) title.textContent = 'Email already verified';
        if (message) message.textContent = 'Your email is already verified. You can sign in to your patient portal.';
        const btn = document.getElementById('btn-send-new-link');
        const form = document.getElementById('resend-verification-form');
        if (btn) btn.textContent = 'Continue to Sign In';
        if (form) {
          form.addEventListener('click', (e) => {
            if (e.target.id === 'btn-send-new-link') {
              e.preventDefault();
              window.location.replace(new URL('./login', document.baseURI).href);
            }
          }, { once: true });
        }
      } else {
        if (title) title.textContent = 'Verification link expired';
        if (message) {
          message.textContent = result?.message
            || 'This verification link is invalid or has expired. Request a new one below.';
        }
      }
    }
  }).catch(() => {
    showState('error');
    const message = document.getElementById('verify-error-message');
    if (message) message.textContent = 'Could not verify your email right now. Please try again or request a new link.';
  });
} else {
  showState('idle');
}
