// scripts/api.js - Shared API client (fetch wrapper) for all backend calls
// Resolve endpoints relative to the current page so the app works from any folder name.
// Consistent JSON: { success, message, data }
// Auto-redirects to login on session expiry (401)
import { readPendingBooking } from './booking-intent.js?v=8';
import { startWork } from './click-feedback.js?v=2';

const API_BASE = new URL('./api/', document.baseURI).href.replace(/\/$/, '');
let csrfToken = '';
let csrfRefreshInFlight = null;

export function setCsrfToken(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

async function refreshCsrfToken() {
  if (csrfRefreshInFlight) return csrfRefreshInFlight;
  csrfRefreshInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE}/auth/me.php`, {
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) return false;
      const body = await response.json();
      const token = body?.success ? body?.data?.csrf_token : '';
      if (typeof token !== 'string' || token === '') return false;
      setCsrfToken(token);
      return true;
    } catch {
      return false;
    }
  })();
  try {
    return await csrfRefreshInFlight;
  } finally {
    csrfRefreshInFlight = null;
  }
}

// Several parts of a page often ask for the same list at the same moment. They
// share one request; nothing is kept once it has been answered.
const readsInFlight = new Map();

function sharedRead(path, options) {
  if (Object.keys(options).length) return apiRequest(path, { ...options, method: 'GET' });
  let read = readsInFlight.get(path);
  if (!read) {
    read = apiRequest(path, { method: 'GET' }).finally(() => {
      if (readsInFlight.get(path) === read) readsInFlight.delete(path);
    });
    readsInFlight.set(path, read);
  }
  // Each caller gets its own copy, so one cannot change another's data.
  return read.then((result) => structuredClone(result));
}

/** Send a change. A list requested before it was saved must not be reused after. */
async function sendChange(path, options) {
  const finishWork = startWork();
  readsInFlight.clear();
  try {
    return await apiRequest(path, options);
  } finally {
    readsInFlight.clear();
    finishWork();
  }
}

async function apiRequest(path, options = {}) {
  const url = `${API_BASE}/${path}`;
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = {
    ...(options.headers || {}),
  };
  if (!isFormData && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (isFormData) delete headers['Content-Type'];
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes((options.method || 'GET').toUpperCase());
  const isPreAuthMutation = /^(?:login\.php|signup\.php|auth\/(?:password-reset|password-reset-confirm|resend-verification|verify-email)\.php|setup\/first-admin\.php)$/.test(path);

  const config = {
    ...options,
    headers,
    credentials: 'include', // send cookies (PHP session)
    cache: 'no-store',
  };

  // Some shared hosts only accept GET and POST, so edits and deletes travel as
  // POST with the real method in a header (see includes/request_method.php).
  const method = (options.method || 'GET').toUpperCase();
  if (['PUT', 'PATCH', 'DELETE'].includes(method)) {
    config.method = 'POST';
    headers['X-HTTP-Method-Override'] = method;
  }

  if (config.body && typeof config.body !== 'string' && !(config.body instanceof FormData)) {
    config.body = JSON.stringify(config.body);
  }

  try {
    // Some portal entry paths (restored tabs, direct deep links, or newly
    // loaded feature modules) can issue a mutation before the shell has
    // populated its in-memory token. Bootstrap it from the authenticated
    // session before sending the request so the action does not fail once.
    if (isMutation && !isPreAuthMutation && !csrfToken) await refreshCsrfToken();
    if (isMutation && csrfToken) config.headers = { ...config.headers, 'X-CSRF-Token': csrfToken };
    let res = await fetch(url, config);

    // A stale page/module instance or a refreshed PHP session can leave the
    // in-memory token out of sync. Refresh only after the server specifically
    // rejects CSRF, then retry this request once with the current session token.
    if (res.status === 403 && isMutation) {
      let csrfRejected = false;
      try {
        const errorBody = await res.clone().json();
        csrfRejected = typeof errorBody?.message === 'string'
          && errorBody.message.toLowerCase().includes('security token is missing or expired');
      } catch { /* leave non-JSON/other forbidden responses untouched */ }
      if (csrfRejected && await refreshCsrfToken()) {
        const retryHeaders = { ...config.headers, 'X-CSRF-Token': csrfToken };
        res = await fetch(url, { ...config, headers: retryHeaders });
      }
    }

    // Session expired -> redirect to login, except when we are already on the
    // sign-in page. During MFA, a 401 means the pending challenge expired; a
    // hard redirect would wipe the panel and hide the real error message.
    if (res.status === 401) {
      sessionStorage.removeItem('br-dental-clinic-session');
      const onLoginPage = /(^|\/)login(?:\.html)?(?:[/?#]|$)/.test(window.location.pathname + window.location.search + window.location.hash);
      if (!onLoginPage) {
        const bookingIntent = Boolean(readPendingBooking());
        window.location.replace(new URL(bookingIntent ? './login?intent=booking' : './login', document.baseURI).href);
      }
      let message = 'Session expired. Please sign in again.';
      try {
        const body = await res.clone().json();
        if (body && body.message) message = body.message;
      } catch { /* keep default message */ }
      return { success: false, message, data: null, status: 401 };
    }

    // A missing endpoint or a server crash returns HTML, not JSON. Report the
    // real status instead of failing with a confusing parse error.
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      console.error('API returned non-JSON:', res.status, url);
      return {
        success: false,
        message: res.status === 404
          ? 'This feature is unavailable (endpoint not found).'
          : 'The server returned an unexpected response.',
        data: null,
        status: res.status,
      };
    }

    const data = await res.json();
    // Let page helpers (such as form drafts) react to a successful change.
    if (isMutation && data && data.success) {
      window.dispatchEvent(new CustomEvent('br:api-success', { detail: { path } }));
    }
    return data;
  } catch (err) {
    console.error('API error:', err);
    return { success: false, message: 'Unable to connect to the server.', data: null };
  }
}

export const api = {
  get: (path, options = {}) => sharedRead(path, options),
  post: (path, body) => sendChange(path, { method: 'POST', body }),
  patch: (path, body) => sendChange(path, { method: 'PATCH', body }),
  del: (path, body) => sendChange(path, { method: 'DELETE', body }),
  upload: (path, formData) => sendChange(path, { method: 'POST', body: formData }),
};

export async function getSessionUser() {
  try {
    const res = await fetch(`${API_BASE}/auth/me.php?optional=1`, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.success ? body.data : null;
  } catch { return null; }
}

export async function redirectIfSignedIn() {
  const data = await getSessionUser();
  const role = data && data.user ? data.user.role : null;
  if (!role) return;
  const wantsBooking = new URLSearchParams(window.location.search).get('intent') === 'booking'
    || Boolean(readPendingBooking());
  const page = role === 'super-admin' ? './admin' : (wantsBooking ? './patient?view=book&complete_booking=1' : './patient');
  window.location.replace(new URL(page, document.baseURI).href);
}

export default api;
