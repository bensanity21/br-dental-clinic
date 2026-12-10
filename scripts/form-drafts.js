// scripts/form-drafts.js - Keep unsent form progress across a page refresh.
//
// What it does
// - Remembers what the user typed into page forms and modal forms, in
//   sessionStorage (this browser tab only), and puts it back after a refresh
//   or when the same modal is opened again.
// - Never stores passwords, MFA/authenticator codes, setup keys, tokens,
//   hidden or file inputs, or search boxes.
// - Forgets a draft when the form is submitted successfully, reset or
//   cancelled, when its modal is closed, and forgets every draft on sign-in
//   and sign-out.
//
// Opt a form or field out with the data-no-draft attribute.

const PREFIX = 'br-draft:';
const SKIP_TYPES = new Set(['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image', 'search']);
const SENSITIVE = /pass|mfa|totp|otp|secret|token|recovery|csrf|captcha|card|cvv|setup[-_]?key/i;
const SUBMIT_WINDOW_MS = 20000;
const RESTORE_WINDOW_MS = 4000;

const pageId = (window.location.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/');
let lastSubmitted = null; // { key, at }

function storage() {
  try { return window.sessionStorage; } catch { return null; }
}

function containerKey(container) {
  if (!container) return '';
  if (container.id === 'modal-body') {
    const title = document.getElementById('modal-title')?.textContent.trim() || '';
    return title ? 'modal:' + title : '';
  }
  return container.id ? 'form:' + container.id : '';
}

function storageKey(key) { return PREFIX + pageId + '|' + key; }

function containerOf(el) {
  return el?.closest?.('#modal-body') || el?.closest?.('form') || null;
}

function fieldKey(el) {
  const base = el.id || el.name || '';
  if (!base) return '';
  return el.type === 'radio' ? (el.name || base) + '=' + el.value : base;
}

function isDraftable(el) {
  if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return false;
  if (SKIP_TYPES.has((el.type || '').toLowerCase())) return false;
  if (el.closest('[data-no-draft]')) return false;
  const hint = [el.id, el.name, el.getAttribute('autocomplete'), el.closest('form')?.id].join(' ');
  if (SENSITIVE.test(hint) || el.getAttribute('autocomplete') === 'one-time-code') return false;
  return Boolean(fieldKey(el));
}

function readDraft(key) {
  const store = storage();
  if (!store || !key) return null;
  try { return JSON.parse(store.getItem(storageKey(key)) || 'null'); } catch { return null; }
}

function writeDraft(key, fields) {
  const store = storage();
  if (!store || !key) return;
  try {
    if (Object.keys(fields).length) store.setItem(storageKey(key), JSON.stringify(fields));
    else store.removeItem(storageKey(key));
  } catch { /* storage full or blocked: drafts are best effort */ }
}

export function clearDraft(key) {
  const store = storage();
  if (store && key) store.removeItem(storageKey(key));
}

export function clearAllDrafts() {
  const store = storage();
  if (!store) return;
  for (let i = store.length - 1; i >= 0; i -= 1) {
    const k = store.key(i);
    if (k && k.startsWith(PREFIX)) store.removeItem(k);
  }
}

function fieldValue(el) {
  if (el.type === 'checkbox' || el.type === 'radio') return { c: el.checked };
  if (el instanceof HTMLSelectElement && el.multiple) return { m: [...el.selectedOptions].map((o) => o.value) };
  return { v: el.value };
}

// Save only the fields the user actually changed, so values the page loads
// from the server are not frozen into the draft.
function rememberField(el) {
  const container = containerOf(el);
  const key = containerKey(container);
  if (!key) return;
  const draft = readDraft(key) || {};
  if (el.type === 'radio') {
    // Only one radio in a group can be checked: drop the group's old entries.
    Object.keys(draft).forEach((k) => { if (k.startsWith((el.name || el.id) + '=')) delete draft[k]; });
  }
  draft[fieldKey(el)] = fieldValue(el);
  writeDraft(key, draft);
}

function findField(container, key) {
  const [name, radioValue] = key.split('=');
  if (radioValue !== undefined) {
    return [...container.querySelectorAll('input[type="radio"]')]
      .find((r) => (r.name || r.id) === name && r.value === radioValue) || null;
  }
  const escaped = window.CSS?.escape ? CSS.escape(name) : name;
  return container.querySelector('#' + escaped) || container.querySelector('[name="' + escaped + '"]');
}

function applyValue(el, saved) {
  if ('c' in saved) {
    if (el.checked === saved.c) return true;
    el.checked = saved.c;
  } else if ('m' in saved) {
    const want = new Set(saved.m);
    [...el.options].forEach((o) => { o.selected = want.has(o.value); });
  } else {
    if (el.value === saved.v) return true;
    if (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === saved.v)) return false; // options not loaded yet
    el.value = saved.v;
  }
  // Let the page's own listeners react (dependent selects, previews...).
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

// Restore a container's draft. Pages often fill forms from the server or load
// select options a moment later, so keep re-applying for a short window until
// the user edits the field themselves.
const userTouched = new WeakSet();
function restore(container) {
  const key = containerKey(container);
  const draft = readDraft(key);
  if (!draft) return;
  const started = Date.now();
  const attempts = new Map();
  const run = () => {
    if (containerKey(container) !== key || !container.isConnected) return true;
    let pending = false;
    Object.entries(draft).forEach(([fk, saved]) => {
      const el = findField(container, fk);
      if (!el || !isDraftable(el) || userTouched.has(el)) { if (!el) pending = true; return; }
      const n = attempts.get(fk) || 0;
      if (n >= 4) return;
      const before = JSON.stringify(fieldValue(el));
      const ok = applyValue(el, saved);
      if (before !== JSON.stringify(fieldValue(el))) attempts.set(fk, n + 1);
      if (!ok) pending = true;
    });
    return !pending && Date.now() - started > RESTORE_WINDOW_MS;
  };
  run();
  const observer = new MutationObserver(() => { run(); });
  observer.observe(container, { childList: true, subtree: true });
  [300, 1000, 2000].forEach((ms) => setTimeout(run, ms));
  setTimeout(() => { run(); observer.disconnect(); }, RESTORE_WINDOW_MS);
}

function init() {
  // Remember user edits (trusted events only, so restores are not re-saved).
  const onEdit = (event) => {
    if (!event.isTrusted) return;
    const el = event.target;
    if (!isDraftable(el)) return;
    userTouched.add(el);
    rememberField(el);
  };
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);

  // A submit only clears the draft once the server accepts it.
  document.addEventListener('submit', (event) => {
    const key = containerKey(containerOf(event.target) || event.target);
    if (key) lastSubmitted = { key, at: Date.now() };
  }, true);
  window.addEventListener('br:api-success', (event) => {
    const path = String(event.detail?.path || '');
    if (/^(?:login\.php|auth\/logout\.php|auth\/mfa\.php)/.test(path)) { clearAllDrafts(); return; }
    if (lastSubmitted && Date.now() - lastSubmitted.at < SUBMIT_WINDOW_MS) {
      clearDraft(lastSubmitted.key);
      lastSubmitted = null;
    }
  });

  // Reset and Cancel clear the draft.
  document.addEventListener('reset', (event) => clearDraft(containerKey(event.target)), true);
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button, a');
    if (!button) return;
    const form = button.closest('form');
    if (!form || button.type === 'submit') return;
    const label = (button.textContent || '').trim();
    if (/^cancel$/i.test(label) || /cancel/i.test(button.id || '')) clearDraft(containerKey(form));
  }, true);

  // Modal forms: restore when the same modal opens; any close (save or cancel) clears it.
  document.addEventListener('br:modal-opened', (event) => {
    const body = event.detail?.body;
    if (body) restore(body);
  });
  document.addEventListener('br:modal-closed', (event) => {
    const title = String(event.detail?.title || '').trim();
    if (title) clearDraft('modal:' + title);
  });

  // Page forms present now or added later.
  document.querySelectorAll('form[id]').forEach((form) => { if (!form.closest('#modal-body')) restore(form); });
  new MutationObserver((mutations) => {
    mutations.forEach((m) => m.addedNodes.forEach((node) => {
      if (!(node instanceof Element) || node.closest('#modal-body')) return;
      const forms = node.matches('form[id]') ? [node] : [...node.querySelectorAll('form[id]')];
      forms.forEach(restore);
    }));
  }).observe(document.body, { childList: true, subtree: true });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
