// scripts/site-dentists.js - Public list of dentists, clinic hours and the
// appointment date picker.
import {
  esc, initials, loadClinicInfo, loadDentists, initSiteNav, initBookingLinks, stampYear,
} from './site.js?v=19';
import { renderAllClinicHours } from './clinic-hours.js?v=1';
import { createBookingCalendar, formatLongDate } from './booking-calendar.js?v=4';

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** [1..6] -> "Monday to Saturday" style short text from the dentist's real schedule. */
function workingDaysText(days) {
  const list = [...new Set((days || []).map(Number))].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!list.length) return '';
  const contiguous = list.every((d, i) => i === 0 || d === list[i - 1] + 1);
  if (contiguous && list.length >= 3) return WEEKDAY_SHORT[list[0] - 1] + '–' + WEEKDAY_SHORT[list[list.length - 1] - 1];
  return list.map((d) => WEEKDAY_SHORT[d - 1]).join(', ');
}

const list = document.getElementById('dentists-list');
const continueLink = document.getElementById('date-picker-continue');
const dentistChoices = document.getElementById('date-picker-dentists');
const valueText = document.getElementById('date-picker-value');
const hint = document.getElementById('date-picker-hint');
let chosenDentist = '';
let chosenDate = '';
let calendar = null;

// Registered before initBookingLinks so a disabled Continue never navigates.
continueLink?.addEventListener('click', (event) => {
  if (!chosenDate) {
    event.preventDefault();
    event.stopImmediatePropagation();
    hint?.classList.add('is-error');
    if (hint) hint.textContent = 'Choose an available date on the calendar first.';
    document.querySelector('#date-picker-calendar .bk-cal-day[tabindex="0"]')?.focus();
  }
}, true);

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo(renderAllClinicHours);

function updateContinue() {
  if (!continueLink) return;
  const params = new URLSearchParams();
  if (chosenDate) params.set('date', chosenDate);
  if (chosenDentist) params.set('dentist', chosenDentist);
  continueLink.setAttribute('href', 'book' + (params.toString() ? '?' + params.toString() : ''));
  continueLink.classList.toggle('is-disabled', !chosenDate);
  continueLink.setAttribute('aria-disabled', chosenDate ? 'false' : 'true');
  if (valueText) valueText.textContent = chosenDate ? formatLongDate(chosenDate) : 'No date chosen yet';
  if (hint) {
    hint.classList.remove('is-error');
    hint.textContent = chosenDate ? 'You can still change the date, time and dentist in the next step.' : 'Choose a date to continue.';
  }
}

function initDatePicker(dentists) {
  const host = document.getElementById('date-picker-calendar');
  if (!host) return;
  const bookable = dentists.filter((d) => d.is_bookable !== false);
  if (dentistChoices) {
    dentistChoices.insertAdjacentHTML('beforeend', bookable.map((d) =>
      '<button type="button" role="radio" class="bk-pill" data-dentist="' + esc(d.id) + '" aria-checked="false" tabindex="-1">' + esc(d.full_name) + '</button>').join(''));
    dentistChoices.addEventListener('click', (event) => {
      const pill = event.target.closest('[data-dentist]');
      if (!pill) return;
      chosenDentist = pill.dataset.dentist;
      dentistChoices.querySelectorAll('[data-dentist]').forEach((p) => {
        const on = p === pill;
        p.classList.toggle('is-selected', on);
        p.setAttribute('aria-checked', String(on));
        p.tabIndex = on ? 0 : -1;
      });
      updateContinue();
      calendar?.refresh();
    });
    dentistChoices.addEventListener('keydown', (event) => {
      const pills = [...dentistChoices.querySelectorAll('[data-dentist]')];
      const index = pills.indexOf(event.target.closest('[data-dentist]'));
      const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (index < 0 || !delta) return;
      event.preventDefault();
      const next = pills[(index + delta + pills.length) % pills.length];
      next.click();
      next.focus();
    });
  }
  calendar = createBookingCalendar(host, {
    label: 'Appointment dates',
    getParams: () => ({ dentist_id: chosenDentist }),
    onSelect: (date) => { chosenDate = date; updateContinue(); },
    onLoad: ({ failed, availability }) => {
      // A different dentist may not work the chosen date: clear it.
      if (!failed && chosenDate && availability[chosenDate] && !availability[chosenDate].available) {
        chosenDate = '';
        calendar.setValue('');
        updateContinue();
      }
    },
  });
  updateContinue();
}

function renderDentists() {
  loadDentists((dentists, { changed, final }) => {
    if (changed) paintDentists(dentists);
    // The date picker is set up once, from the current list.
    if (final) initDatePicker(dentists);
  });
}

function paintDentists(dentists) {
  list?.classList.remove('list-loading');
  if (!list) return;

  if (!dentists.length) {
    list.innerHTML = '<p class="text-sub">Dentist information is unavailable right now. Please call the clinic.</p>';
    return;
  }

  list.innerHTML = dentists.map((dentist) => {
    const name = esc(dentist.full_name);
    const days = workingDaysText(dentist.working_weekdays);
    const availability = dentist.is_bookable === false
      ? '<p class="dentist-card-days is-off">' + esc(dentist.schedule_label || 'Currently Unavailable') + '</p>'
      : (days ? '<p class="dentist-card-days">Works ' + esc(days) + '</p>' : '');
    return '<article class="dentist-card">' +
      '<div class="site-dentist-avatar" aria-hidden="true">' + esc(initials(dentist.full_name)) + '</div>' +
      '<div class="dentist-card-body">' +
        '<h3>' + name + '</h3>' +
        '<p class="site-dentist-role">' + esc(dentist.specialization || 'General Dentistry') + '</p>' +
        availability +
        '<p>Sees patients at <span data-clinic="name">BR Dental Clinic</span> during the clinic\'s opening hours. ' +
          'Choose this dentist when you book and you will only be offered the days they work.</p>' +
      '</div>' +
      '</article>';
  }).join('');
}

renderDentists();
