// scripts/modules/dentists.js - public/portal dentist lists and booking select.
import { api, showToast, escapeHtml } from '../portal-context.js?v=3';

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   updateBookingSummary: () => void,
 * }} deps
 */
export function createDentists({ el, updateBookingSummary }) {
  async function renderDentists() {
    const res = await api.get('dentists/list.php');
    if (!res.success) { showToast('Failed to load dentists.', 'error'); return; }
    const dentists = res.data || [];

    if (el.bookDentistField) {
      el.bookDentistField.innerHTML = '<option value="">' + (dentists.length ? '-- Choose a Dentist --' : 'No dentists are available') + '</option>' +
        dentists.map((dentist) => '<option value="' + Number(dentist.id) + '">' + escapeHtml(dentist.full_name) + (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') + '</option>').join('');
      el.bookDentistField.disabled = dentists.length === 0;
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
        return '<article class="card profile-card-large">' +
          '<div class="dentist-avatar" aria-hidden="true">' + escapeHtml(initialsText) + '</div>' +
          '<div class="dentist-info">' +
            '<h2>' + name + '</h2>' +
            '<p class="dentist-role">' + role + '</p>' +
            '<hr class="divider">' +
            '<p><strong>Verified Qualifications:</strong> <span class="text-sub">Verified Practitioner</span></p>' +
            '<p><strong>Clinic:</strong> <span class="text-sub" data-clinic="name">BR Dental Clinic</span></p>' +
            '<p><strong>Clinical Schedule:</strong> <span class="text-sub" data-clinic="hours-days">Not provided</span></p>' +
          '</div>' +
          '</article>';
      }).join('');
    }
  }

  async function populateBookingDentist() {
    await renderDentists();
  }

  return { renderDentists, populateBookingDentist };
}
