// scripts/focus-record.js - Scroll to a linked row and highlight it briefly.
//
// Rows that a notification can point at carry data-focus-key="<type>-<id>",
// e.g. data-focus-key="appointment-42". After the view has loaded the right
// page, focusRow() waits for the row, scrolls it into view and highlights it
// for a few seconds.

const HIGHLIGHT_MS = 3500;
const FADE_MS = 900;
const WAIT_MS = 4000;

export function focusKey(type, id) {
  return String(type) + '-' + Number(id);
}

function visibleRow(key) {
  return [...document.querySelectorAll('[data-focus-key="' + key + '"]')]
    .find((row) => row.offsetParent !== null) || null;
}

/** Resolve to true once the row is highlighted, false if it never appears. */
export function focusRow(key) {
  return new Promise((resolve) => {
    const started = Date.now();
    const attempt = () => {
      const row = visibleRow(key);
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // Move keyboard focus to the row (not in the tab order) so keyboard
        // and screen-reader users land on it; CSS shows a quiet focus ring.
        if (!row.hasAttribute('tabindex')) row.setAttribute('tabindex', '-1');
        row.focus({ preventScroll: true });
        clearTimeout(Number(row.dataset.focusTimer) || 0);
        row.classList.remove('is-focus-fading');
        row.classList.add('is-focus-highlight');
        // Hold the tint, then fade it out smoothly (see css/portal.css).
        row.dataset.focusTimer = String(setTimeout(() => {
          row.classList.add('is-focus-fading');
          row.classList.remove('is-focus-highlight');
          row.dataset.focusTimer = String(setTimeout(() => row.classList.remove('is-focus-fading'), FADE_MS));
        }, HIGHLIGHT_MS));
        resolve(true);
        return;
      }
      if (Date.now() - started > WAIT_MS) { resolve(false); return; }
      setTimeout(attempt, 120);
    };
    attempt();
  });
}
