// scripts/focus-record.js - Scroll to a linked row and highlight it briefly.
//
// Rows that a notification can point at carry data-focus-key="<type>-<id>",
// e.g. data-focus-key="appointment-42". After the view has loaded the right
// page, focusRow() waits for the row, scrolls it into view and highlights it
// for a few seconds.
//
// Options (all optional; staff pages use the defaults):
//   wait                 how long to wait for the row to appear (ms)
//   hold                 how long the highlight stays before it fades (ms)
//   keepThroughRerender  if the list is redrawn while the highlight is on
//                        (a background refresh), highlight the new copy too
//   openCollapsed        if the only copy sits in a closed <details>, open it

const HIGHLIGHT_MS = 3500;
const FADE_MS = 900;
const WAIT_MS = 4000;

export function focusKey(type, id) {
  return String(type) + '-' + Number(id);
}

function rowsFor(key) {
  return [...document.querySelectorAll('[data-focus-key="' + key + '"]')];
}

function visibleRow(key) {
  return rowsFor(key).find((row) => row.offsetParent !== null) || null;
}

/** A copy hidden only because its <details> section is closed: open it. */
function rowInClosedSection(key) {
  for (const row of rowsFor(key)) {
    const section = row.closest('details:not([open])');
    if (!section || !section.closest('.page-view.active')) continue;
    section.open = true;
    if (row.offsetParent !== null) return row;
  }
  return null;
}

function highlight(row, hold) {
  clearTimeout(Number(row.dataset.focusTimer) || 0);
  row.classList.remove('is-focus-fading');
  row.classList.add('is-focus-highlight');
  // Hold the tint, then fade it out smoothly (see css/portal.css).
  row.dataset.focusTimer = String(setTimeout(() => {
    row.classList.add('is-focus-fading');
    row.classList.remove('is-focus-highlight');
    row.dataset.focusTimer = String(setTimeout(() => row.classList.remove('is-focus-fading'), FADE_MS));
  }, hold));
}

let stopFollowing = null;

/** Resolve to true once the row is highlighted, false if it never appears. */
export function focusRow(key, options = {}) {
  const wait = Number(options.wait) > 0 ? Number(options.wait) : WAIT_MS;
  const hold = Number(options.hold) > 0 ? Number(options.hold) : HIGHLIGHT_MS;
  // A new request replaces any highlight still being followed.
  if (stopFollowing) { stopFollowing(); stopFollowing = null; }
  return new Promise((resolve) => {
    const started = Date.now();
    const attempt = () => {
      const row = visibleRow(key) || (options.openCollapsed ? rowInClosedSection(key) : null);
      if (row) {
        row.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
        // Move keyboard focus to the row (not in the tab order) so keyboard
        // and screen-reader users land on it; CSS shows a quiet focus ring.
        if (!row.hasAttribute('tabindex')) row.setAttribute('tabindex', '-1');
        row.focus({ preventScroll: true });
        highlight(row, hold);
        if (options.keepThroughRerender && typeof MutationObserver === 'function') {
          const until = Date.now() + hold;
          const observer = new MutationObserver(() => {
            if (Date.now() > until) { observer.disconnect(); return; }
            const current = visibleRow(key);
            if (current && !current.classList.contains('is-focus-highlight')) highlight(current, Math.max(300, until - Date.now()));
          });
          observer.observe(document.body, { childList: true, subtree: true });
          const timer = setTimeout(() => observer.disconnect(), hold + 100);
          stopFollowing = () => { observer.disconnect(); clearTimeout(timer); };
        }
        resolve(true);
        return;
      }
      if (Date.now() - started > wait) { resolve(false); return; }
      setTimeout(attempt, 120);
    };
    attempt();
  });
}
