// scripts/click-feedback.js - show at once that a click was received while the
// server saves the change. It never claims success: the page's own message does
// that after the server confirms.
const RECENT_CLICK_MS = 1000;
let lastButton = null;
let lastClickAt = 0;
let running = 0;

if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button, a.btn, [role="button"]');
    if (!button) return;
    lastButton = button;
    lastClickAt = performance.now();
  }, true);
}

/** The button behind this request, or null when no click started it. */
function clickedButton() {
  if (!lastButton || performance.now() - lastClickAt > RECENT_CLICK_MS) return null;
  // A confirmed dialog is already closed and focus is back on the button that
  // opened it, so that is the one to mark.
  const visible = lastButton.isConnected && lastButton.offsetParent !== null;
  const button = visible ? lastButton : document.activeElement?.closest?.('button, a.btn');
  // Buttons with their own loading label already show that they are working.
  return button && button.getAttribute('aria-busy') !== 'true' ? button : null;
}

/** Call when a change is sent; call the returned function when it is answered. */
export function startWork() {
  if (typeof document === 'undefined') return () => {};
  const button = clickedButton();
  running += 1;
  document.documentElement.classList.add('is-working');
  button?.classList.add('is-waiting');
  return () => {
    running = Math.max(0, running - 1);
    if (!running) document.documentElement.classList.remove('is-working');
    button?.classList.remove('is-waiting');
  };
}
