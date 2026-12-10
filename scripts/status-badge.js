// scripts/status-badge.js - one status badge style for the whole site.
//
// Every status badge is colored text on a matching light pill background, and
// a given status always maps to the same color class on every page. Colors are
// defined once in css/portal.css (.status-tag + .status-<slug>).
import { escapeHtml } from './escape.js';

/** CSS class suffix for a status label, e.g. "Partially paid" -> "partially-paid". */
export function statusSlug(status) {
  return String(status || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
}

/** HTML for a status badge. `label` defaults to the status text itself. */
export function statusBadge(status, label = status, extraClass = '') {
  const text = String(label ?? status ?? '');
  return '<span class="status-tag status-' + escapeHtml(statusSlug(status)) + (extraClass ? ' ' + escapeHtml(extraClass) : '') + '">' + escapeHtml(text) + '</span>';
}
