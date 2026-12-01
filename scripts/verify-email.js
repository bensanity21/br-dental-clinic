import { api } from './api.js?v=9';

const status = document.getElementById('verification-status');
const form = document.getElementById('resend-verification-form');

function setStatus(message, type = 'info') {
  if (!status) return;
  status.textContent = message;
  status.className = `alert alert-${type}`;
}

const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
if (token && window.history?.replaceState) {
  window.history.replaceState(null, '', window.location.pathname);
  setStatus('Checking your verification link…');
  api.post('auth/verify-email.php', { token }).then((result) => {
    if (result?.success) {
      setStatus(result.message || 'Your email is verified. You can now sign in.', 'success');
      form?.classList.add('hidden');
    } else {
      setStatus(result?.message || 'This link is invalid or expired. Request a new one.', 'danger');
    }
  }).catch(() => setStatus('Could not verify your email right now. Please try again.', 'danger'));
} else {
  setStatus('Enter the email used for your patient account to request a new verification link.', 'info');
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const emailInput = document.getElementById('verification-email');
  const email = emailInput?.value.trim() || '';
  if (!email || !emailInput?.checkValidity()) {
    emailInput?.focus();
    setStatus('Enter a valid email address.', 'danger');
    return;
  }

  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    const result = await api.post('auth/resend-verification.php', { email });
    setStatus(result?.message || 'If this address can be verified, a new link will be sent.', result?.success ? 'success' : 'info');
  } catch {
    setStatus('If this address can be verified, a new link will be sent. Please try again later.', 'info');
  } finally {
    if (submit) submit.disabled = false;
  }
});
