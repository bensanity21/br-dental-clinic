// scripts/modules/dentists.js - public/portal dentist lists and booking select.
// Booking dropdown filters out dentists with no active schedule (Unavailable).
import { api, showToast, escapeHtml } from '../portal-context.js?v=7';

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   updateBookingSummary: () => void,
 * }} deps
 */
export function createDentists({ el, updateBookingSummary }) {
  /** Cached list from the last dentists/list.php load. */
  let cachedDentists = [];

  async function renderDentists() {
    const res = await api.get('dentists/list.php');
    if (!res.success) { showToast('Failed to load dentists.', 'error'); return; }
    const dentists = res.data || [];
    cachedDentists = dentists;

    if (el.bookDentistField) {
      // Booking: only dentists with an active/default schedule (not all-days-off).
      const bookable = dentists.filter((d) => d.is_bookable !== false);
      const unavailable = dentists.filter((d) => d.is_bookable === false);
      let options = '<option value="">' +
        (bookable.length ? '-- Choose a Dentist --' : 'No dentists are currently available') +
        '</option>';
      options += bookable.map((dentist) =>
        '<option value="' + Number(dentist.id) + '">' +
          escapeHtml(dentist.full_name) +
          (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') +
        '</option>'
      ).join('');
      // Show unavailable dentists as disabled options for transparency.
      options += unavailable.map((dentist) =>
        '<option value="' + Number(dentist.id) + '" disabled>' +
          escapeHtml(dentist.full_name) + ' — Currently Unavailable' +
        '</option>'
      ).join('');
      el.bookDentistField.innerHTML = options;
      el.bookDentistField.disabled = bookable.length === 0;
      updateBookingSummary();
    }

    const homeName = document.getElementById('home-dentist-name');
    const homeRole = document.getElementById('home-dentist-role');
    if (homeName) {
      if (dentists.length) {
        const lead = dentists[0];
        homeName.textContent = lead.full_name || 'Our dental team';
        if (homeRole) {
          homeRole.textContent = lead.specialization
            ? lead.specialization + (dentists.length > 1 ? ' · and ' + (dentists.length - 1) + ' more' : '')
            : 'The clinic’s listed dentist.';
        }
      } else {
        homeName.textContent = 'Our dental team';
        if (homeRole) homeRole.textContent = 'Please call the clinic for dentist availability.';
      }
    }

    const list = document.getElementById('patient-dentists-list');
    if (list) {
      if (!dentists.length) {
        list.innerHTML = '<p class="text-sub">Dentist information is unavailable right now. Please call the clinic.</p>';
        return;
      }
      const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      list.innerHTML = dentists.map((dentist) => {
        const name = escapeHtml(dentist.full_name || '');
        const initialsText = (dentist.full_name || 'DR')
          .split(/\s+/)
          .filter((part) => part && part.toLowerCase() !== 'dr' && part.toLowerCase() !== 'dr.')
          .map((part) => part.charAt(0).toUpperCase())
          .slice(0, 2)
          .join('') || 'DR';
        const role = escapeHtml(dentist.specialization || 'Dentist');
        const unavailable = dentist.is_bookable === false;
        const workingDays = Array.isArray(dentist.working_weekdays)
          ? dentist.working_weekdays.map((day) => weekdayNames[Number(day) - 1]).filter(Boolean)
          : [];
        const consecutiveDays = workingDays.length > 1 && workingDays.every((day, index) =>
          weekdayNames.indexOf(day) === weekdayNames.indexOf(workingDays[0]) + index
        );
        const schedule = unavailable ? 'Currently unavailable' : (workingDays.length
          ? (consecutiveDays ? workingDays[0] + ' – ' + workingDays[workingDays.length - 1] : workingDays.join(', '))
          : 'Clinic operating days');
        return '<article class="card dentist-card">' +
          '<div class="dentist-avatar" aria-hidden="true">' + escapeHtml(initialsText) + '</div>' +
          '<div class="dentist-info dentist-card__content">' +
            '<h2>' + name + '</h2>' +
            '<p class="dentist-role">' + (unavailable ? 'Currently Unavailable' : 'Available for appointments') + '</p>' +
            '<hr class="divider">' +
            '<p class="dentist-card__detail"><strong>Specialty</strong><span>' + role + '</span></p>' +
            '<p class="dentist-card__detail"><strong>Available days</strong><span>' + escapeHtml(schedule) + '</span></p>' +
            (unavailable
              ? '<button type="button" class="btn btn-outline btn-sm dentist-card__action" disabled aria-disabled="true">Currently Unavailable</button>'
              : '<a class="btn btn-primary btn-sm dentist-card__action" href="?view=book" data-portal-route="patient-book" data-book-dentist-id="' + Number(dentist.id) + '">Book Appointment</a>') +
          '</div>' +
          '</article>';
      }).join('');
    }
  }

  /** Weekdays (1-7) the selected dentist works; used to disable the date picker. */
  function getSelectedDentistWeekdays() {
    const select = document.getElementById('book-dentist');
    const id = Number(select?.value || 0);
    if (!id) return null; // no dentist → don't restrict
    const dentist = cachedDentists.find((d) => Number(d.id) === id);
    if (!dentist) return null;
    if (dentist.is_bookable === false) return [];
    // default status → clinic open days not available here; null means no weekday lock
    if (dentist.schedule_status === 'default' || !Array.isArray(dentist.working_weekdays)) return null;
    return dentist.working_weekdays.map(Number);
  }

  async function populateBookingDentist() {
    await renderDentists();
  }

  function selectDentistForBooking(dentistId) {
    const selected = cachedDentists.find((dentist) =>
      Number(dentist.id) === Number(dentistId) && dentist.is_bookable !== false
    );
    const select = document.getElementById('book-dentist');
    if (!selected || !select) return false;
    select.value = String(selected.id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value === String(selected.id);
  }

  return { renderDentists, populateBookingDentist, selectDentistForBooking, getSelectedDentistWeekdays, getCachedDentists: () => cachedDentists };
}
