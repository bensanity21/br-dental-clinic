import assert from 'node:assert/strict';
import test from 'node:test';

test('shared API client refreshes a rejected CSRF token and retries once', async () => {
  const calls = [];
  globalThis.document = { baseURI: 'http://localhost/brdentalclinic/admin' };
  globalThis.window = {
    location: { pathname: '/brdentalclinic/admin', search: '', hash: '', replace() {} },
    sessionStorage: { removeItem() {} },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    calls.push({ url, options });
    if (url.endsWith('/auth/me.php')) {
      return new Response(JSON.stringify({ success: true, data: { csrf_token: 'fresh-token' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (calls.filter((call) => call.url.endsWith('/appointments/status.php')).length === 1) {
      return new Response(JSON.stringify({ success: false, message: 'Security token is missing or expired. Refresh the page and try again.' }), {
        status: 403, headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: { status: 'Approved' } }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  const { api } = await import('../scripts/api.js?v=csrf-regression');
  const result = await api.patch('appointments/status.php', { id: 7, status: 'Approved' });
  assert.equal(result.success, true);
  const attempts = calls.filter((call) => call.url.endsWith('/appointments/status.php'));
  assert.equal(attempts.length, 2, 'the rejected mutation should be retried exactly once');
  assert.equal(attempts[1].options.headers['X-CSRF-Token'], 'fresh-token');
});

test('shared API client obtains a session token before a mutation when its cache is empty', async () => {
  const calls = [];
  globalThis.document = { baseURI: 'http://localhost/brdentalclinic/admin' };
  globalThis.window = {
    location: { pathname: '/brdentalclinic/admin', search: '', hash: '', replace() {} },
    sessionStorage: { removeItem() {} },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    calls.push({ url, options });
    if (url.endsWith('/auth/me.php')) {
      return new Response(JSON.stringify({ success: true, data: { csrf_token: 'bootstrapped-token' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: null }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };

  const { api } = await import('../scripts/api.js?v=csrf-bootstrap-regression');
  const result = await api.post('followups.php', { title: 'Recall' });
  assert.equal(result.success, true);
  assert.ok(calls[0].url.endsWith('/auth/me.php'), 'the session token is loaded before the mutation');
  assert.equal(calls[1].options.headers['X-CSRF-Token'], 'bootstrapped-token');
});
