// scripts/modules/dentists.js - public/portal dentist lists and booking select.
// Booking dropdown filters out dentists with no active schedule (Unavailable).
import { api, showToast, escapeHtml } from '../portal-context.js?v=3';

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
      list.innerHTML = dentists.map((dentist) => {
        const name = escapeHtml(dentist.full_name || '');
        const initialsText = (dentist.full_name || 'DR')
          .split(/\s+/)
          .filter((part) => part && part.toLowerCase() !== 'dr' && part.toLowerCase() !== 'dr.')
          .map((part) => part.charAt(0).toUpperCase())
          .slice(0, 2)
          .join('') || 'DR';
        const role = escapeHtml(dentist.specialization || 'Dentist');
        const status = dentist.is_bookable === false
          ? '<p class="dentist-role" style="color:#b91c1c;">Currently Unavailable</p>'
          : '<p class="dentist-role">' + role + '</p>';
        return '<article class="card profile-card-large">' +
          '<div class="dentist-avatar" aria-hidden="true">' + escapeHtml(initialsText) + '</div>' +
          '<div class="dentist-info">' +
            '<h2>' + name + '</h2>' +
            status +
            '<hr class="divider">' +
            '<p><strong>Verified Qualifications:</strong> <span class="text-sub">Verified Practitioner</span></p>' +
            '<p><strong>Clinic:</strong> <span class="text-sub" data-clinic="name">BR Dental Clinic</span></p>' +
            '<p><strong>Clinical Schedule:</strong> <span class="text-sub">' +
              escapeHtml(dentist.schedule_label || 'Clinic Hours') + '</span></p>' +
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

  return { renderDentists, populateBookingDentist, getSelectedDentistWeekdays, getCachedDentists: () => cachedDentists };
}
