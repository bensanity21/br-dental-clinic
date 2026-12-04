// scripts/appearance.js - apply patient display prefs (font scale + dark mode).
// Used on portal load; settings UI saves via api/preferences/appearance.php.

const FONT_MIN = 0.85;
const FONT_MAX = 1.35;
const FONT_DEFAULT = 1;

export function clampFontScale(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return FONT_DEFAULT;
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(n * 100) / 100));
}

/** Apply theme + font scale to the document (no network). */
export function applyAppearance({ ui_theme = 'light', ui_font_scale = FONT_DEFAULT } = {}) {
  const theme = ui_theme === 'dark' ? 'dark' : 'light';
  const scale = clampFontScale(ui_font_scale);
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.setProperty('--font-scale', String(scale));
  // Keep meta theme-color roughly in sync when present.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#0f172a' : '#0F766E');
  }
  return { ui_theme: theme, ui_font_scale: scale };
}

/** Read live values from the DOM (for the settings form). */
export function getAppliedAppearance() {
  const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim();
  return {
    ui_theme: theme,
    ui_font_scale: clampFontScale(raw === '' ? FONT_DEFAULT : raw),
  };
}

export default applyAppearance;
