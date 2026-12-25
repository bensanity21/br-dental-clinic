// scripts/modules/patient-home.js - the patient portal home page.
//
// Greeting, the next upcoming appointment (with the same Reschedule / Cancel
// actions as My visits), a few service cards that lead into booking, and the
// jump links into the visits page sections. Uses only data the portal already
// loads: appointments/mine.php and the active service catalog.
import { api } from '../api.js?v=17';
import { escapeHtml } from '../escape.js';
import { bindServiceMediaFallback } from '../service-media.js?v=4';
import { renderPatientServiceCard } from '../service-card.js?v=2';
import { isPatientVisibleService } from '../service-visibility.js';
import { formatClinicDate } from '../date-format.js?v=1';

const ACTIVE_STATUSES = ['Pending', 'Approved'];
const HOME_SERVICE_COUNT = 6;

const manilaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

function greetingForNow() {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function slotMinutes(slot) {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(slot || '').trim());
  if (!match) return 0;
  let hour = Number(match[1]) % 12;
  if (match[3].toUpperCase() === 'PM') hour += 12;
  return hour * 60 + Number(match[2]);
}

function friendlyDate(isoDate) {
  const raw = String(isoDate || '').slice(0, 10);
  const date = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return { weekday: '', day: '', month: '', full: String(isoDate || '') };
  return {
    day: String(date.getUTCDate()),
    month: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' }).format(date),
    full: formatClinicDate(raw),
  };
}

const statusClass = (status) => 'ph-status ph-status--' + String(status || 'pending').toLowerCase().replace(/[^a-z]+/g, '-');

export function createPatientHome({ getUser, getCatalog, loadServices, onBookService, navigate }) {
  let bound = false;

  function paintGreeting() {
    const firstName = String(getUser()?.full_name || '').trim().split(/\s+/)[0] || 'there';
    document.querySelectorAll('[data-ph-first-name]').forEach((node) => { node.textContent = firstName; });
    document.querySelectorAll('[data-ph-greeting]').forEach((node) => { node.textContent = greetingForNow(); });
  }

  async function renderNextAppointment() {
    const box = document.getElementById('patient-next-appointment');
    if (!box) return;
    const res = await api.get('appointments/mine.php');
    if (!res.success) {
      box.innerHTML = '<div class="ph-next__empty"><p>We couldn\'t load your appointments right now.</p>' +
        '<button type="button" class="btn btn-outline btn-sm" data-ph-retry>Try again</button></div>';
      return;
    }
    const today = manilaToday();
    const upcoming = (res.data || [])
      .filter((a) => ACTIVE_STATUSES.includes(a.status) && String(a.appointment_date || '') >= today)
      .sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date)) || slotMinutes(a.time_slot) - slotMinutes(b.time_slot));
    const next = upcoming[0];
    if (!next) {
      box.innerHTML = '<div class="ph-next__empty">' +
        '<span class="ph-next__empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18M12 12v5M9.5 14.5h5"></path></svg></span>' +
        '<div><h3>No upcoming appointments</h3><p>Ready for your next checkup? Booking takes just a few steps.</p></div>' +
        '<button type="button" class="btn btn-primary" data-ph-book>Book Appointment</button></div>';
      return;
    }
    const when = friendlyDate(next.appointment_date);
    const more = upcoming.length > 1 ? '<p class="ph-next__more">You have ' + (upcoming.length - 1) + ' more upcoming ' + (upcoming.length === 2 ? 'visit' : 'visits') + '.</p>' : '';
    box.innerHTML = '<article class="ph-next__card" aria-label="Next appointment on ' + escapeHtml(when.full) + '">' +
      '<div class="ph-next__date" aria-hidden="true"><span>' + escapeHtml(when.month) + '</span><strong>' + escapeHtml(when.day) + '</strong><span>' + escapeHtml(String(next.appointment_date || '').slice(0, 4)) + '</span></div>' +
      '<div class="ph-next__body">' +
        '<p class="ph-next__when">' + escapeHtml(when.full) + ' · ' + escapeHtml(String(next.time_slot || '').replace(/\s+/g, ' ').trim().replace(/^0(?=\d:)/, '')) + '</p>' +
        '<h3>' + escapeHtml(next.service_name || 'Dental visit') + '</h3>' +
        '<p class="ph-next__meta">' + (next.dentist_name ? 'with ' + escapeHtml(next.dentist_name) : '') + (next.visit_type ? ' · ' + escapeHtml(next.visit_type) : '') + '</p>' +
        '<span class="' + statusClass(next.status) + '">' + escapeHtml(next.status === 'Pending' ? 'Pending approval' : next.status) + '</span>' +
        more +
      '</div>' +
      '<div class="ph-next__actions">' +
        '<button type="button" class="btn btn-outline btn-sm" data-ph-action="reschedule" data-appointment-id="' + Number(next.id) + '" data-appointment-date="' + escapeHtml(next.appointment_date) + '">Reschedule</button>' +
        '<button type="button" class="btn btn-outline btn-sm ph-btn-danger" data-ph-action="cancel" data-appointment-id="' + Number(next.id) + '">Cancel</button>' +
      '</div>' +
    '</article>';
  }

  async function renderHomeServices() {
    const box = document.getElementById('patient-home-services');
    if (!box) return;
    let catalog = getCatalog() || [];
    if (!catalog.length) {
      await loadServices();
      catalog = getCatalog() || [];
    }
    catalog = catalog.filter(isPatientVisibleService);
    if (!catalog.length) {
      box.innerHTML = '<p class="ph-next__loading">Services will appear here once the clinic lists them.</p>';
      return;
    }
    bindServiceMediaFallback(box);
    box.innerHTML = catalog.slice(0, HOME_SERVICE_COUNT).map((service) => renderPatientServiceCard(service, 'data-ph-book-service')).join('');
  }

  /** Open My visits and scroll to one of its sections. */
  async function openVisitsSection(headingId) {
    if (!document.getElementById('view-patient-appointments')?.classList.contains('active')) await navigate('patient-appointments');
    const heading = document.getElementById(headingId);
    if (!heading) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = heading.closest('section, .page-header') || heading;
    requestAnimationFrame(() => target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }));
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }

  function bind() {
    if (bound) return;
    bound = true;
    const jumpLinks = [...document.querySelectorAll('.ph-jump__link')];
    const setActiveJumpLink = (targetId) => {
      const activeLink = jumpLinks.find((link) => link.dataset.phSection === targetId);
      if (!activeLink) return;
      jumpLinks.forEach((link) => {
        const active = link === activeLink;
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', 'location'); else link.removeAttribute('aria-current');
      });
    };
    if ('IntersectionObserver' in window && jumpLinks.length) {
      const sectionObserver = new IntersectionObserver((entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting)
          .sort((a, b) => Math.abs(a.boundingClientRect.top) - Math.abs(b.boundingClientRect.top));
        if (visible[0]) setActiveJumpLink(visible[0].target.querySelector('h2')?.id || visible[0].target.id);
      }, { rootMargin: '-18% 0px -68% 0px', threshold: 0 });
      jumpLinks.forEach((link) => {
        const heading = document.getElementById(link.dataset.phSection);
        const section = heading?.closest('section, .page-header');
        if (section) sectionObserver.observe(section);
      });
    }
    document.addEventListener('click', async (event) => {
      const section = event.target.closest('[data-ph-section]');
      if (section) {
        const sectionTarget = section.getAttribute('data-ph-section');
        setActiveJumpLink(sectionTarget);
        await openVisitsSection(section.getAttribute('data-ph-section'));
        return;
      }
      const book = event.target.closest('[data-ph-book]');
      if (book) { await navigate('patient-book'); return; }
      const bookService = event.target.closest('[data-ph-book-service]');
      if (bookService) { await onBookService(Number(bookService.getAttribute('data-ph-book-service'))); return; }
      if (event.target.closest('[data-ph-retry]')) { await renderNextAppointment(); return; }
      const action = event.target.closest('[data-ph-action]');
      if (!action) return;
      const id = Number(action.getAttribute('data-appointment-id'));
      if (action.getAttribute('data-ph-action') === 'reschedule') await window.rescheduleApt(id, action.getAttribute('data-appointment-date'));
      else await window.cancelApt(id);
    });
    // Cancel / reschedule refresh notifications; keep the card in step.
    document.addEventListener('brdentalclinic:notifications-updated', () => {
      if (document.getElementById('view-patient-home')?.classList.contains('active')) renderNextAppointment();
    });
  }

  /** servicesReady: the services list, when the caller is already loading it. */
  async function render(servicesReady = null) {
    bind();
    paintGreeting();
    await Promise.all([renderNextAppointment(), Promise.resolve(servicesReady).then(renderHomeServices)]);
  }

  // Bind right away: the section tabs on My Visits must work even when the
  // portal opens there directly (refresh, bookmark, link) and Home never rendered.
  // Every handler here only reacts to patient-page data-ph-* elements.
  bind();
  return { render, renderNextAppointment, renderHomeServices, openVisitsSection };
}
