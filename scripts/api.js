// scripts/api.js - Shared API client (fetch wrapper) for all backend calls
// Resolve endpoints relative to the current page so the app works from any folder name.
// Consistent JSON: { success, message, data }
// Auto-redirects to login on session expiry (401)

const API_BASE = new URL('./api/', document.baseURI).href.replace(/\/$/, '');
let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

async function apiRequest(path, options = {}) {
  const url = `${API_BASE}/${path}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes((options.method || 'GET').toUpperCase()) && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  const config = {
    ...options,
    headers,
    credentials: 'include', // send cookies (PHP session)
    cache: 'no-store',
  };

  if (config.body && typeof config.body !== 'string' && !(config.body instanceof FormData)) {
    config.body = JSON.stringify(config.body);
  }

  try {
    const res = await fetch(url, config);

    // Session expired -> redirect to login, except when we are already on the
    // sign-in page. During MFA, a 401 means the pending challenge expired; a
    // hard redirect would wipe the panel and hide the real error message.
    if (res.status === 401) {
      sessionStorage.removeItem('br-dental-clinic-session');
      const onLoginPage = /(^|\/)login\.html(?:[?#]|$)/.test(window.location.pathname + window.location.search + window.location.hash);
      if (!onLoginPage) {
        window.location.replace(new URL('./login.html', document.baseURI).href);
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
    return data;
  } catch (err) {
    console.error('API error:', err);
    return { success: false, message: 'Unable to connect to the server.', data: null };
  }
}

export const api = {
  get: (path, options = {}) => apiRequest(path, { ...options, method: 'GET' }),
  post: (path, body) => apiRequest(path, { method: 'POST', body }),
  patch: (path, body) => apiRequest(path, { method: 'PATCH', body }),
  del: (path, body) => apiRequest(path, { method: 'DELETE', body }),
};

export async function getSessionUser() {
  try {
    const res = await fetch(`${API_BASE}/auth/me.php`, { credentials: 'include', cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.success ? body.data : null;
  } catch { return null; }
}

export async function redirectIfSignedIn() {
  const data = await getSessionUser();
  const role = data && data.user ? data.user.role : null;
  if (!role) return;
  const wantsBooking = new URLSearchParams(window.location.search).get('intent') === 'booking';
  const page = (role === 'super-admin' || role === 'doctor') ? './admin.html' : (wantsBooking ? './user.html#view-patient-services' : './user.html');
  window.location.replace(new URL(page, document.baseURI).href);
}

export default api;
