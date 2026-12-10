// scripts/focus-record.js - Scroll to a linked row and highlight it briefly.
//
// Rows that a notification can point at carry data-focus-key="<type>-<id>",
// e.g. data-focus-key="appointment-42". After the view has loaded the right
// page, focusRow() waits for the row, scrolls it into view and highlights it
// for a few seconds.

const HIGHLIGHT_MS = 4000;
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
        row.classList.remove('is-focus-highlight');
        void row.offsetWidth; // restart the animation if it is already running
        row.classList.add('is-focus-highlight');
        setTimeout(() => row.classList.remove('is-focus-highlight'), HIGHLIGHT_MS);
        resolve(true);
        return;
      }
      if (Date.now() - started > WAIT_MS) { resolve(false); return; }
      setTimeout(attempt, 120);
    };
    attempt();
  });
}
