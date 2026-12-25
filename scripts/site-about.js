// scripts/site-about.js - About page: live clinic details and dental team.
import {
  esc, initials, loadClinicInfo, loadDentists, initSiteNav, initBookingLinks, stampYear,
} from './site.js?v=19';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo();

/**
 * The team is read from api/dentists/list.php instead of being written into the
 * page, so adding or removing a dentist in the portal always shows up here. The
 * static markup keeps a readable fallback in case the request fails.
 */
const grid = document.getElementById('about-dentists-grid');
const lead = document.getElementById('about-lead-dentist');

function renderDentalTeam() {
  loadDentists((dentists, { changed }) => { if (changed) paintDentalTeam(dentists); });
}

function paintDentalTeam(dentists) {
  if (!dentists.length) {
    if (grid) {
      grid.innerHTML = '<p class="text-sub">Our dentist details are unavailable right now. ' +
        'Please call the clinic and we will confirm who is available.</p>';
    }
    if (lead) lead.textContent = 'The clinic is led by our resident dental team.';
    return;
  }

  // The API sorts alphabetically for display; the clinic's principal dentist is
  // the earliest registered one (lowest id), which is who the About copy means.
  if (lead) {
    const principal = dentists.slice().sort((a, b) => Number(a.id) - Number(b.id))[0];
    lead.innerHTML = 'The clinic is led by <strong>' + esc(principal.full_name) + '</strong>.';
  }

  if (!grid) return;
  grid.innerHTML = dentists.map((dentist) => {
    const name = esc(dentist.full_name);
    return '<article class="site-card site-dentist-card">' +
        '<div class="site-dentist-avatar" aria-hidden="true">' + esc(initials(dentist.full_name)) + '</div>' +
        '<div>' +
          '<h3>' + name + '</h3>' +
          '<p class="site-dentist-role">' + esc(dentist.specialization || 'General Dentistry') + '</p>' +
          '<p>Available during the clinic\'s opening hours. Choose ' + name +
            ' when you book and you will only be offered the days they work.</p>' +
        '</div>' +
      '</article>';
  }).join('');
}

renderDentalTeam();
