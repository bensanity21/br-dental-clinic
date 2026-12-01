// scripts/escape.js - single HTML-escape helper shared by portal, site, and toast.
/** Escape a value for safe interpolation into HTML text or quoted attributes. */
export function escapeHtml(text) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(text ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

export default escapeHtml;
