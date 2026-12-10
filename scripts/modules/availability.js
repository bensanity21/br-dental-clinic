// scripts/modules/availability.js - dentist availability (weekly hours + days off).
//
// Extracted from portal.js. The module owns its state and exposes:
//
//   initAvailability({ getRole })   // wire the page once the shell renders
//   await renderAdminDentists()     // the router's entry point
//
// The host passes a role reader instead of sharing module state, so neither
// file can silently depend on the other's internals.

import { api, showToast, confirmModal, escapeHtml } from '../portal-context.js?v=6';

export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

let availabilityState = {
  dentistId: null,
  days: [],
  daysOff: [],
  clinicHours: { start_minute: 480, end_minute: 1020 },
};
let getRole = () => '';

/** minutes from midnight -> "HH:MM" for <input type="time"> */
export function minutesToTime(minutes) {
  const m = Math.max(0, Math.min(1439, Number(minutes) || 0));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/** "HH:MM" from <input type="time"> -> minutes from midnight */
export function timeToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function renderAvailabilityDays() {
  const container = document.getElementById('availability-days');
  if (!container) return;
  container.innerHTML = WEEKDAY_NAMES.map((name, index) => {
    const weekday = index + 1;
    const row = availabilityState.days.find((d) => Number(d.weekday) === weekday);
    const enabled = Boolean(row);
    const start = row ? Number(row.start_minute) : availabilityState.clinicHours.start_minute;
    const end = row ? Number(row.end_minute) : availabilityState.clinicHours.end_minute;
    return '<div class="availability-row' + (enabled ? '' : ' is-off') + '" data-weekday="' + weekday + '">' +
      '<label class="availability-toggle">' +
        '<input type="checkbox" data-avail-toggle="' + weekday + '"' + (enabled ? ' checked' : '') + '>' +
        '<span>' + name + '</span>' +
      '</label>' +
      '<div class="availability-times">' +
        '<input type="time" data-avail-start="' + weekday + '" value="' + minutesToTime(start) + '" aria-label="' + name + ' start time"' + (enabled ? '' : ' disabled') + '>' +
        '<span class="availability-dash">to</span>' +
        '<input type="time" data-avail-end="' + weekday + '" value="' + minutesToTime(end) + '" aria-label="' + name + ' end time"' + (enabled ? '' : ' disabled') + '>' +
      '</div>' +
    '</div>';
  }).join('');
}

export function renderDaysOff() {
  const tbody = document.getElementById('days-off-tbody');
  if (!tbody) return;
  if (!availabilityState.daysOff.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">No days off scheduled.</td></tr>';
    return;
  }
  tbody.innerHTML = availabilityState.daysOff
    .slice()
    .sort((a, b) => String(a.off_date).localeCompare(String(b.off_date)))
    .map((row) => '<tr>' +
      '<td>' + escapeHtml(row.off_date) + '</td>' +
      '<td>' + escapeHtml(row.reason || '—') + '</td>' +
      '<td><button type="button" class="btn btn-sm btn-outline" data-remove-day-off="' + escapeHtml(row.off_date) + '">Remove</button></td>' +
      '</tr>').join('');
}

/** Pull the current form values into availabilityState.days. */
export function collectAvailabilityFromForm() {
  const days = [];
  WEEKDAY_NAMES.forEach((_, index) => {
    const weekday = index + 1;
    const toggle = document.querySelector('[data-avail-toggle="' + weekday + '"]');
    if (!toggle || !toggle.checked) return;
    const start = timeToMinutes(document.querySelector('[data-avail-start="' + weekday + '"]')?.value);
    const end = timeToMinutes(document.querySelector('[data-avail-end="' + weekday + '"]')?.value);
    days.push({ weekday, start_minute: start, end_minute: end });
  });
  return days;
}

/** Apply an availability payload to the page. */
export function applyAvailabilityData(data) {
  availabilityState.dentistId = data.dentist_id || availabilityState.dentistId;
  availabilityState.days = data.availability || [];
  availabilityState.daysOff = data.days_off || [];
  availabilityState.clinicHours = data.clinic_hours || { start_minute: 480, end_minute: 1020 };
  availabilityState.scheduleStatus = data.schedule_status || 'default';

  const statusEl = document.getElementById('avail-schedule-status');
  if (statusEl) {
    const status = availabilityState.scheduleStatus;
    statusEl.textContent = data.schedule_label
      || (status === 'active' ? 'Active Schedule'
        : status === 'unavailable' ? 'Unavailable - All Days Off'
        : 'Using Default Clinic Hours');
    statusEl.className = 'avail-status-badge avail-status-badge--' + status;
    statusEl.hidden = false;
  }

  const hint = document.getElementById('avail-dentist-hint');
  if (hint) {
    if (availabilityState.scheduleStatus === 'unavailable') {
      hint.textContent = 'All days are off — patients cannot book this dentist until you save working days.';
    } else if (availabilityState.scheduleStatus === 'active') {
      hint.textContent = 'Custom schedule active (' + availabilityState.days.length + ' working day(s)). Clinic hours are '
        + minutesToTime(availabilityState.clinicHours.start_minute) + ' to ' + minutesToTime(availabilityState.clinicHours.end_minute) + '.';
    } else {
      hint.textContent = 'No custom schedule yet — this dentist follows the clinic schedule until you save.';
    }
  }
  renderAvailabilityDays();
  renderDaysOff();
}

export async function loadDentistAvailability(dentistId) {
  availabilityState.dentistId = dentistId ? Number(dentistId) : null;
  const hint = document.getElementById('avail-dentist-hint');

  if (!availabilityState.dentistId) {
    availabilityState.days = [];
    availabilityState.daysOff = [];
    renderAvailabilityDays();
    renderDaysOff();
    return;
  }

  const res = await api.get('dentists/availability.php?dentist_id=' + encodeURIComponent(availabilityState.dentistId));
  if (!res.success) {
    if (hint) hint.textContent = res.message || 'Could not load availability.';
    showToast(res.message || 'Could not load availability.', 'error');
    return;
  }
  applyAvailabilityData(res.data);
}

export async function renderAdminDentists() {
  const select = document.getElementById('avail-dentist-select');
  if (!select) return;

  const res = await api.get('dentists/list.php');
  if (!res.success) { showToast(res.message || 'Could not load dentists.', 'error'); return; }
  const dentists = res.data || [];
  if (!dentists.length) {
    select.innerHTML = '<option value="">No dentists registered yet</option>';
    return;
  }

  const previous = availabilityState.dentistId;
  select.innerHTML = dentists
    .map((d) => '<option value="' + Number(d.id) + '">' + escapeHtml(d.full_name) + '</option>')
    .join('');

  // Keep the dentist the admin was looking at, otherwise show the first one.
  const keep = previous && dentists.some((d) => Number(d.id) === Number(previous));
  select.value = String(keep ? previous : Number(dentists[0].id));
  await loadDentistAvailability(select.value);
}

/** Wire the availability page once the shell has rendered. */
export function initAvailability(context = {}) {
  getRole = typeof context.getRole === 'function' ? context.getRole : () => '';

  const availSelect = document.getElementById('avail-dentist-select');
    if (availSelect) availSelect.addEventListener('change', () => loadDentistAvailability(availSelect.value));

  document.getElementById('btn-add-dentist')?.addEventListener('click', async () => {
    const name = (window.prompt('Dentist full name (e.g. Dr. Juan Dela Cruz)') || '').trim();
    if (!name) return;
    const specialization = (window.prompt('Specialization (optional, e.g. General Dentistry)') || '').trim();
    const res = await api.post('dentists/create.php', {
      full_name: name,
      specialization,
    });
    if (res.success) {
      showToast('Dentist added.');
      await renderAdminDentists();
    } else {
      showToast(res.message || 'Could not add dentist.', 'error');
    }
  });

  // Toggling a weekday enables or disables its two time inputs.
  const availDays = document.getElementById('availability-days');
  if (availDays) availDays.addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-avail-toggle]');
    if (!toggle) return;
    const weekday = toggle.getAttribute('data-avail-toggle');
    toggle.closest('.availability-row')?.classList.toggle('is-off', !toggle.checked);
    document.querySelectorAll('[data-avail-start="' + weekday + '"], [data-avail-end="' + weekday + '"]')
      .forEach((input) => { input.disabled = !toggle.checked; });
  });

  document.getElementById('btn-apply-clinic-hours')?.addEventListener('click', () => {
    const { start_minute, end_minute } = availabilityState.clinicHours;
    document.querySelectorAll('[data-avail-toggle]').forEach((toggle) => {
      toggle.checked = true;
      const weekday = toggle.getAttribute('data-avail-toggle');
      toggle.closest('.availability-row')?.classList.remove('is-off');
      const startInput = document.querySelector('[data-avail-start="' + weekday + '"]');
      const endInput = document.querySelector('[data-avail-end="' + weekday + '"]');
      if (startInput) { startInput.disabled = false; startInput.value = minutesToTime(start_minute); }
      if (endInput) { endInput.disabled = false; endInput.value = minutesToTime(end_minute); }
    });
    showToast('Clinic hours copied to every day.');
  });

  // Quick action: uncheck every day (On Leave) — still requires Save.
  document.getElementById('btn-set-all-days-off')?.addEventListener('click', () => {
    document.querySelectorAll('[data-avail-toggle]').forEach((toggle) => {
      toggle.checked = false;
      const weekday = toggle.getAttribute('data-avail-toggle');
      toggle.closest('.availability-row')?.classList.add('is-off');
      document.querySelectorAll('[data-avail-start="' + weekday + '"], [data-avail-end="' + weekday + '"]')
        .forEach((input) => { input.disabled = true; });
    });
    const statusEl = document.getElementById('avail-schedule-status');
    if (statusEl) {
      statusEl.textContent = 'Unavailable - All Days Off (unsaved)';
      statusEl.className = 'avail-status-badge avail-status-badge--unavailable';
      statusEl.hidden = false;
    }
    showToast('All days unchecked. Click Save availability to apply (On Leave).');
  });

  document.getElementById('btn-add-day-off')?.addEventListener('click', () => {
    const dateField = document.getElementById('day-off-date');
    const reasonField = document.getElementById('day-off-reason');
    const offDate = dateField?.value || '';
    if (!offDate) { showToast('Choose the date to take off.', 'error'); return; }
    if (availabilityState.daysOff.some((row) => row.off_date === offDate)) {
      showToast('That date is already listed as a day off.', 'error');
      return;
    }
    availabilityState.daysOff.push({ off_date: offDate, reason: (reasonField?.value || '').trim() || null });
    renderDaysOff();
    if (dateField) dateField.value = '';
    if (reasonField) reasonField.value = '';
  });

  const daysOffTbody = document.getElementById('days-off-tbody');
  if (daysOffTbody) daysOffTbody.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-day-off]');
    if (!button) return;
    const offDate = button.getAttribute('data-remove-day-off');
    availabilityState.daysOff = availabilityState.daysOff.filter((row) => row.off_date !== offDate);
    renderDaysOff();
  });

  const availabilityForm = document.getElementById('availability-form');
  if (availabilityForm) availabilityForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!availabilityState.dentistId) { showToast('Choose a dentist first.', 'error'); return; }

    const days = collectAvailabilityFromForm();
    // Validate the same rules the API enforces, so the error is immediate.
    for (const day of days) {
      const name = WEEKDAY_NAMES[day.weekday - 1];
      if (day.start_minute === null || day.end_minute === null) {
        showToast('Enter both times for ' + name + '.', 'error');
        return;
      }
      if (day.end_minute <= day.start_minute) {
        showToast(name + ': the end time must be after the start time.', 'error');
        return;
      }
      if (day.end_minute - day.start_minute < 60) {
        showToast(name + ': working hours must be at least 60 minutes.', 'error');
        return;
      }
    }

    const isAllDaysOff = days.length === 0;
    const confirmed = await confirmModal({
      title: isAllDaysOff ? 'Mark dentist unavailable?' : 'Save availability?',
      message: isAllDaysOff
        ? 'Saving with all days unchecked marks this dentist Unavailable (On Leave). Patients will not be able to book them.'
        : 'This changes which appointment slots patients can book for this dentist.',
      confirmLabel: isAllDaysOff ? 'Save as On Leave' : 'Save',
      danger: isAllDaysOff,
    });
    if (!confirmed) return;

    const button = document.getElementById('btn-save-availability');
    if (button) button.disabled = true;
    try {
      const res = await api.patch('dentists/availability.php', {
        dentist_id: availabilityState.dentistId,
        availability: days,
        days_off: availabilityState.daysOff.map((row) => ({
          off_date: row.off_date,
          reason: row.reason || '',
        })),
      });
      if (!res.success) {
        showToast(res.message || 'Could not save availability.', 'error');
        return;
      }
      showToast('Availability saved.');
      await loadDentistAvailability(availabilityState.dentistId);
    } finally {
      if (button) button.disabled = false;
    }
  });
}
