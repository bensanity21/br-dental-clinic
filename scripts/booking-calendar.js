// scripts/booking-calendar.js - Month calendar for choosing an appointment date.
//
// Availability comes from api/appointments/calendar.php, which applies the
// same rules as the time-slot lookup. Past, closed, days-off and fully booked
// dates are shown but cannot be chosen. Keyboard: arrow keys move by day/week,
// Home/End jump within the week, PageUp/PageDown change month, Enter/Space pick.

import { api } from './api.js?v=14';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const REASONS = {
  past: 'Date has passed',
  closed: 'Clinic closed',
  off: 'Dentist not available',
  full: 'No free times left',
};

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => y + '-' + pad(m + 1) + '-' + pad(d);

/** "2026-12-14" -> "Monday, December 14, 2026" */
export function formatLongDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

function clinicToday() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
  } catch { /* use the device date */ }
  const now = new Date();
  return iso(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * @param {HTMLElement} container
 * @param {{ getParams?: () => object, onSelect?: (date: string) => void, value?: string, label?: string }} options
 */
export function createBookingCalendar(container, options = {}) {
  const today = clinicToday();
  let selected = options.value || '';
  let viewYear;
  let viewMonth;
  let focusDate = '';
  let availability = {};
  let request = 0;
  let loading = false;
  let failed = false;

  const startFrom = selected && selected >= today ? selected : today;
  viewYear = Number(startFrom.slice(0, 4));
  viewMonth = Number(startFrom.slice(5, 7)) - 1;

  container.classList.add('bk-cal');
  container.innerHTML =
    '<div class="bk-cal-head">' +
      '<button type="button" class="bk-cal-nav" data-cal-prev aria-label="Previous month">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<h3 class="bk-cal-title" aria-live="polite"></h3>' +
      '<button type="button" class="bk-cal-nav" data-cal-next aria-label="Next month">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>' +
    '</div>' +
    '<div class="bk-cal-grid" role="grid" aria-label="' + (options.label || 'Appointment dates') + '"></div>' +
    '<p class="bk-cal-status" role="status" aria-live="polite"></p>' +
    '<ul class="bk-cal-legend" aria-hidden="true">' +
      '<li><span class="bk-cal-swatch is-available"></span>Available</li>' +
      '<li><span class="bk-cal-swatch is-selected"></span>Selected</li>' +
      '<li><span class="bk-cal-swatch is-unavailable"></span>Unavailable</li>' +
    '</ul>';

  const title = container.querySelector('.bk-cal-title');
  const grid = container.querySelector('.bk-cal-grid');
  const status = container.querySelector('.bk-cal-status');
  const prev = container.querySelector('[data-cal-prev]');
  const next = container.querySelector('[data-cal-next]');

  const monthKey = () => viewYear + '-' + pad(viewMonth + 1);
  const isBeforeCurrentMonth = (y, m) => (y * 12 + m) <= (Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1);

  function dayState(date) {
    if (date < today) return { available: false, reason: 'past' };
    if (loading || failed) return { available: false, reason: null };
    return availability[date] || { available: false, reason: 'closed' };
  }

  function render() {
    const first = new Date(viewYear, viewMonth, 1);
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    title.textContent = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    prev.disabled = isBeforeCurrentMonth(viewYear, viewMonth);
    container.classList.toggle('is-loading', loading);

    if (!focusDate || focusDate.slice(0, 7) !== monthKey()) {
      if (selected && selected.slice(0, 7) === monthKey()) focusDate = selected;
      else if (today.slice(0, 7) === monthKey()) focusDate = today;
      else focusDate = iso(viewYear, viewMonth, 1);
    }

    const rows = [];
    let cells = WEEKDAYS.map((name, i) => '<span class="bk-cal-dow" role="columnheader"><abbr title="' + WEEKDAY_LONG[i] + '">' + name + '</abbr></span>');
    rows.push('<div class="bk-cal-row" role="row">' + cells.join('') + '</div>');
    cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push('<span class="bk-cal-pad" role="gridcell"></span>');
    for (let day = 1; day <= daysInMonth; day++) {
      const date = iso(viewYear, viewMonth, day);
      const state = dayState(date);
      const isSelected = date === selected;
      const classes = ['bk-cal-day'];
      if (state.available) classes.push('is-available');
      else classes.push('is-unavailable');
      if (isSelected) classes.push('is-selected');
      if (date === today) classes.push('is-today');
      const reason = state.reason ? REASONS[state.reason] : '';
      const label = formatLongDate(date) + (state.available ? ', available' : (reason ? ', ' + reason.toLowerCase() : ', unavailable')) + (isSelected ? ', selected' : '');
      cells.push('<span role="gridcell"' + (isSelected ? ' aria-selected="true"' : '') + '><button type="button" class="' + classes.join(' ') + '" data-date="' + date + '"' +
        ' tabindex="' + (date === focusDate ? '0' : '-1') + '"' +
        (state.available ? '' : ' aria-disabled="true"') +
        ' aria-label="' + label + '"' + (reason ? ' title="' + reason + '"' : '') + '>' + day + '</button></span>');
      if (cells.length === 7) { rows.push('<div class="bk-cal-row" role="row">' + cells.join('') + '</div>'); cells = []; }
    }
    if (cells.length) {
      while (cells.length < 7) cells.push('<span class="bk-cal-pad" role="gridcell"></span>');
      rows.push('<div class="bk-cal-row" role="row">' + cells.join('') + '</div>');
    }
    grid.innerHTML = rows.join('');

    if (loading) status.textContent = 'Checking available dates…';
    else if (failed) status.textContent = 'Available dates could not be loaded. Try again in a moment.';
    else if (!Object.values(availability).some((d) => d.available)) status.textContent = 'No available dates this month. Try the next month.';
    else status.textContent = '';
  }

  async function load() {
    const sequence = ++request;
    loading = true;
    failed = false;
    render();
    const params = new URLSearchParams({ month: monthKey() });
    const extra = typeof options.getParams === 'function' ? options.getParams() : {};
    Object.entries(extra || {}).forEach(([key, value]) => { if (value) params.set(key, String(value)); });
    const res = await api.get('appointments/calendar.php?' + params.toString());
    if (sequence !== request) return;
    loading = false;
    if (res.success && res.data && res.data.dates) {
      availability = res.data.dates;
    } else {
      availability = {};
      failed = true;
    }
    render();
    if (typeof options.onLoad === 'function') options.onLoad({ failed, availability: { ...availability } });
  }

  function moveMonth(delta, keepFocusDay) {
    const target = new Date(viewYear, viewMonth + delta, 1);
    if (delta < 0 && isBeforeCurrentMonth(viewYear, viewMonth)) return false;
    viewYear = target.getFullYear();
    viewMonth = target.getMonth();
    if (keepFocusDay) {
      const day = Math.min(keepFocusDay, new Date(viewYear, viewMonth + 1, 0).getDate());
      focusDate = iso(viewYear, viewMonth, day);
    } else {
      focusDate = '';
    }
    load();
    return true;
  }

  function choose(date) {
    const state = dayState(date);
    if (!state.available) return;
    selected = date;
    focusDate = date;
    render();
    grid.querySelector('[data-date="' + date + '"]')?.focus();
    if (typeof options.onSelect === 'function') options.onSelect(date);
  }

  prev.addEventListener('click', () => moveMonth(-1));
  next.addEventListener('click', () => moveMonth(1));
  grid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-date]');
    if (button) choose(button.dataset.date);
  });
  grid.addEventListener('keydown', (event) => {
    const button = event.target.closest('[data-date]');
    if (!button) return;
    const current = new Date(button.dataset.date + 'T00:00:00');
    let delta = 0;
    switch (event.key) {
      case 'ArrowLeft': delta = -1; break;
      case 'ArrowRight': delta = 1; break;
      case 'ArrowUp': delta = -7; break;
      case 'ArrowDown': delta = 7; break;
      case 'Home': delta = -current.getDay(); break;
      case 'End': delta = 6 - current.getDay(); break;
      case 'PageUp': event.preventDefault(); moveMonth(-1, current.getDate()); return;
      case 'PageDown': event.preventDefault(); moveMonth(1, current.getDate()); return;
      case 'Enter': case ' ': event.preventDefault(); choose(button.dataset.date); return;
      default: return;
    }
    event.preventDefault();
    const target = new Date(current);
    target.setDate(target.getDate() + delta);
    const targetIso = iso(target.getFullYear(), target.getMonth(), target.getDate());
    if (targetIso < today) return;
    if (target.getMonth() !== viewMonth || target.getFullYear() !== viewYear) {
      viewYear = target.getFullYear();
      viewMonth = target.getMonth();
      focusDate = targetIso;
      load().then(() => grid.querySelector('[data-date="' + targetIso + '"]')?.focus());
      return;
    }
    focusDate = targetIso;
    grid.querySelectorAll('[data-date]').forEach((b) => b.setAttribute('tabindex', b.dataset.date === targetIso ? '0' : '-1'));
    grid.querySelector('[data-date="' + targetIso + '"]')?.focus();
  });

  load();

  return {
    refresh: () => load(),
    getValue: () => selected,
    setValue(date, { silent = true } = {}) {
      selected = date || '';
      if (selected && selected.slice(0, 7) !== monthKey() && selected >= today) {
        viewYear = Number(selected.slice(0, 4));
        viewMonth = Number(selected.slice(5, 7)) - 1;
        focusDate = selected;
        load();
      } else {
        render();
      }
      if (!silent && selected && typeof options.onSelect === 'function') options.onSelect(selected);
    },
    isAvailable: (date) => Boolean(availability[date]?.available),
  };
}
