// scripts/portal.js - API-driven portal (patient / super-admin)
// Replaces localStorage demo state with real backend database calls.
// All mutations require confirmModal + go through API endpoints (PDO, prepared statements).

import { api, setCsrfToken } from './api.js?v=17';
import { confirmModal, openModal, closeModal } from './modal.js?v=13';
import { bindPatientAppointmentActions } from './patient-appointment-actions.js?v=1';
import { setButtonLoading } from './loading.js?v=3';
import { showToast } from './toast.js?v=5';
import { setLanguage, t } from './i18n.js?v=7';
import { escapeHtml } from './escape.js';
import { renderReport, initReports } from './modules/reports.js?v=6';
import { renderActivityLog, initActivityLog } from './modules/activity.js?v=7';
import { renderAdminUsers, openCreateUserModal, renderArchives, initUsers } from './modules/users.js?v=17';
import { renderAdminRecords, initRecords, focusAdminRecord } from './modules/records.js?v=22';
import { focusRow, focusKey } from './focus-record.js?v=3';
import { renderAdminDentists, initAvailability } from './modules/availability.js?v=7';
import {
  renderPatientProfile, renderPatientSettings, initProfile,
  profileFormIsDirty, resetProfileEdit,
} from './modules/profile.js?v=11';
import { createNotifications } from './modules/notifications.js?v=7';
import { renderAdminIpList, bindAdminIp } from './modules/admin-ip.js?v=5';
import { renderGlobalSearch, isDestinationAvailable } from './modules/search.js?v=6';
import { createAppointments } from './modules/appointments.js?v=27';
import { createBooking } from './modules/booking.js?v=17';
import { createBookingSteps } from './booking-steps.js?v=9';
import { patientBookingFormDraftKey, clearPatientBookingFormDraftForUser, clearGuestBookingDraft } from './booking-intent.js?v=8';
import { createServices } from './modules/services.js?v=19';
import { createDentists } from './modules/dentists.js?v=9';
import { createDashboard } from './modules/dashboard.js?v=11';
import { renderFollowUps, initFollowUps, focusFollowUp } from './modules/followups.js?v=14';
import { renderTransactions, initTransactions, focusTransaction } from './modules/transactions.js?v=12';
import { showPageGuide, initPageGuides } from './modules/page-guides.js?v=6';
import { applyAppearance } from './appearance.js?v=1';
import { createPatientHome } from './modules/patient-home.js?v=14';

let currentUser = null;
let role = '';

function paintNoShowWarning(strikeValue) {
  const count = Number(strikeValue) || 0;
  const warning = document.getElementById('patient-no-show-warning');
  warning?.classList.toggle('hidden', role !== 'patient' || count < 1);
  const copy = warning?.querySelector('[data-no-show-warning-copy]');
  if (copy) copy.textContent = count === 1
    ? 'Your account has one active no-show warning. If this is incorrect or you need help, contact the clinic.'
    : 'Your account has ' + count + ' active no-show strikes. Contact the clinic if you need a review or appeal.';
}

// Login roles are only patient and super-admin. Clinic dentists are directory
// rows managed from the admin Availability page — there is no doctor portal.
let dentistInfo = null;
let notificationsApi = null;
let servicesApi = null;
let patientBookingDraftStep = 0;
let patientBookingDraftEnabled = false;

function savePatientBookingDraft(step = patientBookingDraftStep) {
  // Until the saved draft is read back, saving would replace it with an empty form.
  if (!patientBookingDraftEnabled || !patientBookingDraftRestored || role !== 'patient') return;
  const form = document.getElementById('booking-form');
  if (!form) return;
  patientBookingDraftStep = Number.isInteger(Number(step)) ? Number(step) : 0;
  const fields = {};
  form.querySelectorAll('input[id], select[id], textarea[id]').forEach((field) => {
    fields[field.id] = field.type === 'checkbox' ? field.checked : field.value;
  });
  const hasValues = Boolean(fields['book-service'] || fields['book-dentist'] || fields['book-date'] || fields['book-time']
    || String(fields['book-notes'] || '').trim() || String(fields['book-payment-mobile'] || '').trim()
    || fields['book-payment-ack'] || (fields['book-payment-method'] && fields['book-payment-method'] !== 'Cash'));
  if (!hasValues && patientBookingDraftStep === 0) { clearPatientBookingFormDraftForUser(currentUser?.id); return; }
  try { sessionStorage.setItem(patientBookingFormDraftKey(currentUser?.id), JSON.stringify({ fields, step: patientBookingDraftStep })); }
  catch { /* session storage may be disabled */ }
}

// The saved draft is read back once per page load, whichever page the patient
// opens first; otherwise opening Book later would start empty and overwrite it.
let patientBookingDraftRestored = false;
async function restorePatientBookingDraft() {
  if (patientBookingDraftRestored) return;
  patientBookingDraftRestored = true;
  let draft;
  try { draft = JSON.parse(sessionStorage.getItem(patientBookingFormDraftKey(currentUser?.id)) || 'null'); }
  catch { return; }
  if (!draft?.fields || typeof draft.fields !== 'object') return;
  const form = document.getElementById('booking-form');
  if (!form) return;
  patientBookingDraftStep = Math.max(0, Math.min(3, Number(draft.step) || 0));
  // A saved date that has already passed can no longer be booked.
  const today = new Date();
  const todayKey = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
  let timeGone = false;
  if (draft.fields['book-date'] && String(draft.fields['book-date']) < todayKey) {
    timeGone = Boolean(draft.fields['book-time']);
    draft.fields['book-date'] = '';
  }
  Object.entries(draft.fields).forEach(([id, value]) => {
    const field = document.getElementById(id);
    if (!field || value === undefined || value === null) return;
    if (field.type === 'checkbox') field.checked = value === true;
    else if (!(field instanceof HTMLSelectElement) || [...field.options].some((option) => option.value === String(value))) field.value = String(value);
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await bookingApi.refreshBookingSlots();
  const time = document.getElementById('book-time');
  const requestedTime = timeGone ? '' : draft.fields['book-time'];
  if (time && requestedTime && [...time.options].some((option) => option.value === String(requestedTime) && !option.disabled)) {
    time.value = String(requestedTime);
    time.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (requestedTime) {
    timeGone = true;
  }
  // Saved date or time taken or passed: back to Step 2, keeping everything else.
  if (timeGone) patientBookingDraftStep = Math.min(patientBookingDraftStep, 1);
  bookingSteps?.refresh();
  bookingSteps?.showStep(patientBookingDraftStep, { focus: false });
  if (timeGone) showToast('Your saved date and time are no longer available. Please choose another date or time.', 'error');
  bookingApi.updateBookingSummary();
}

async function loadSession() {
  // The patient page asks for its preferences at the same time as the session.
  const preferences = document.getElementById('view-patient-home')
    ? Promise.all([api.get('preferences/language.php'), api.get('preferences/appearance.php')])
    : null;
  const res = await api.get('auth/me.php');
  if (!res.success) return false;
  setCsrfToken(res.data.csrf_token);
  currentUser = res.data.user;
  role = currentUser.role;
  paintNoShowWarning(currentUser.active_no_show_strikes);
  dentistInfo = res.data.dentist || null;
  if (role === 'patient' && preferences) {
    const [languageRes, appearanceRes] = await preferences;
    setLanguage(languageRes.success ? languageRes.data.language_preference : 'en');
    if (appearanceRes.success) applyAppearance(appearanceRes.data);
  } else {
    setLanguage('en');
    applyAppearance({ ui_theme: 'light', ui_font_scale: 1 });
  }
  return true;
}

const el = {
  sidebarToggleBtn: document.getElementById('sidebar-toggle-btn'),
  appSidebar: document.getElementById('app-sidebar'),
  btnProfileToggle: document.getElementById('btn-profile-toggle'),
  profileDropdownPanel: document.getElementById('profile-dropdown-panel'),
  btnNotifToggle: document.getElementById('btn-notif-toggle'),
  notifDropdownPanel: document.getElementById('notif-dropdown-panel'),
  notifCountBadge: document.getElementById('notif-count-badge'),
  notifListContainer: document.getElementById('notif-list-container'),
  patientServiceCards: document.getElementById('patient-service-cards'),
  adminServiceCards: document.getElementById('admin-service-cards'),
  bookServiceSelect: document.getElementById('book-service'),
  bookDentistField: document.getElementById('book-dentist'),
  patientAppointmentsTbody: document.getElementById('patient-appointments-tbody'),
  patientProfileForm: document.getElementById('patient-profile-form'),
  adminTodayTbody: document.getElementById('admin-today-tbody'),
  adminAppointmentsTbody: document.getElementById('admin-appointments-tbody'),
  adminAppointmentFilter: document.getElementById('admin-apt-filter'),
  adminPatientsTbody: document.getElementById('admin-patients-tbody'),
  adminPatientsSearch: document.getElementById('admin-patient-search'),
  adminRecordsTbody: document.getElementById('admin-records-tbody'),
  kpiTotalPatients: document.getElementById('kpi-total-patients'),
  kpiTodayAppointments: document.getElementById('kpi-today-appointments'),
  kpiActiveDentists: document.getElementById('kpi-active-dentists'),
  kpiPendingRequests: document.getElementById('kpi-pending-requests'),
};

notificationsApi = createNotifications({ el });

const appointmentsApi = createAppointments({
  el,
  getRole: () => role,
  getPatientId: () => currentUser?.id,
  refreshNotifications: () => renderNotifications(),
});

const bookingApi = createBooking({
  getServiceCatalog: () => (servicesApi ? servicesApi.getCatalog() : []),
  getPatientId: () => currentUser?.id,
  onBooked: async (bookingResult) => {
    // Success screen in place of the automatic jump; the button below still
    // opens My Appointments with the new appointment highlighted.
    if (!bookingSteps) {
      await switchView('patient-appointments', { appointmentSeed: bookingResult?.appointment });
      return;
    }
    bookingSteps.showSuccess({
      title: 'Appointment booked successfully!',
      message: 'Your request will be sent to the clinic for confirmation. You can review or manage it from My Appointments.',
      actions: [
        { label: 'View my appointments', primary: true, onClick: async () => {
          bookingSteps.startOver();
          await switchView('patient-appointments', { appointmentSeed: bookingResult?.appointment });
        } },
        { label: 'Book another appointment', onClick: () => bookingSteps.startOver() },
      ],
    });
  },
  getSelectedDentistWeekdays: () => {
    try {
      return typeof dentistsApi?.getSelectedDentistWeekdays === 'function'
        ? dentistsApi.getSelectedDentistWeekdays()
        : null;
    } catch {
      return null;
    }
  },
});

// Step-by-step booking presentation over the patient booking form (the form
// keeps its own validation and submit logic in modules/booking.js).
const bookingSteps = document.getElementById('booking-form') ? createBookingSteps({
  form: document.getElementById('booking-form'),
  serviceId: 'book-service',
  dentistId: 'book-dentist',
  dateId: 'book-date',
  timeId: 'book-time',
  paymentId: 'book-payment-method',
  notesId: 'book-notes',
  confirm: (options) => confirmModal(options),
  prefill: (() => {
    const query = new URLSearchParams(location.search);
    if (query.get('view') !== 'patient-book' && query.get('view') !== 'book') return null;
    const picked = {};
    ['date', 'dentist', 'service'].forEach((key) => {
      const value = query.get(key);
      if (value && /^[0-9-]{1,10}$/.test(value)) picked[key] = value;
    });
    return picked;
  })(),
  onClose: () => switchView('patient-home'),
  onStepChange: (step) => savePatientBookingDraft(step),
  onDiscard: () => {
    clearPatientBookingFormDraftForUser(currentUser?.id);
    bookingApi.updateBookingSummary();
    bookingApi.refreshBookingSlots();
  },
}) : null;
document.getElementById('booking-form')?.addEventListener('input', () => savePatientBookingDraft());
document.getElementById('booking-form')?.addEventListener('change', () => savePatientBookingDraft());

// Created after bookingApi so updateBookingSummary can call back into it.
servicesApi = createServices({
  el,
  updateBookingSummary: () => bookingApi.updateBookingSummary(),
  onBookService: async (serviceId) => {
    await switchView('patient-book');
    if (el.bookServiceSelect) {
      el.bookServiceSelect.value = String(serviceId);
      el.bookServiceSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  },
});

const {
  renderPatientAppointments,
  renderAdminAppointments,
  renderAdminTodayAppointments,
} = appointmentsApi;

const { updateBookingSummary, refreshBookingSlots } = bookingApi;

// Legacy globals used by patient-appointment-actions delegation.
window.cancelApt = (id) => appointmentsApi.cancelApt(id);
window.rescheduleApt = (id, date) => appointmentsApi.rescheduleApt(id, date);

async function renderNotifications() {
  await notificationsApi.renderNotifications();
}

function startNotificationPolling() {
  notificationsApi.startNotificationPolling();
  appointmentsApi.startPatientAppointmentPolling();
}

document.addEventListener('brdentalclinic:notifications-updated', async () => {
  if (role !== 'patient') return;
  const response = await api.get('auth/me.php');
  if (!response.success) return;
  currentUser = response.data.user;
  paintNoShowWarning(currentUser.active_no_show_strikes);
});

async function initApp() {
  try {
    const ok = await loadSession();
       if (!ok) {
      // Session invalid or expired -> redirect to login
      window.location.replace(new URL('./login', document.baseURI).href);
      return;
    }
    const onPatientPage = Boolean(document.getElementById('view-patient-home'));
    if (onPatientPage !== (role === 'patient')) {
      window.location.replace(new URL(role === 'patient' ? './patient' : './admin', document.baseURI).href);
      return;
    }

    renderNavigation(); // Inject sidebar + top navbar HTML
    // Fill data-clinic spans injected with the sidebar (hours/phone/address).
    loadClinicInfo();
    bindEvents();
    renderRoleBasedNav();
    // These fill in on their own; the page itself does not wait for them.
    renderNotifications().catch((error) => console.error('Notifications failed to load:', error));
    startNotificationPolling();
    renderDashboardIfRoleAdminOrDoctor().catch((error) => console.error('Dashboard numbers failed to load:', error));
    refreshSidebarBadges();
    const activeView = document.querySelector('.page-view.active');
    const completePendingBooking = new URLSearchParams(location.search).get('complete_booking') === '1';
    const requestedView = requestedPortalView();
    const requestedElement = requestedView ? document.getElementById('view-' + requestedView) : null;
    const secretaryAllowedViews = ['admin-appointments', 'admin-patients', 'admin-records', 'admin-followups', 'admin-activity', 'admin-transactions', 'admin-reports', 'admin-profile', 'admin-settings'];
    const allowedRequestedView = requestedElement && (role === 'patient'
      ? requestedView.startsWith('patient-')
      : role === 'secretary' ? secretaryAllowedViews.includes(requestedView) : requestedView.startsWith('admin-'));
    if (allowedRequestedView) {
      await switchView(requestedView, { push: false });
    } else if (role === 'secretary') await switchView('admin-appointments', { push: false });
    else if (activeView) await switchView(activeView.id.replace('view-', ''), { push: false });
    patientBookingDraftEnabled = role === 'patient';
    if (role === 'patient' && requestedView === 'patient-book') await restorePatientBookingDraft();
    if (role === 'patient' && completePendingBooking && requestedView === 'patient-book') {
      await bookingApi.completePendingGuestBooking();
    }
    if (role === 'patient') appointmentsApi.resumeRescheduleApt();
  } catch (err) {
    console.error('Init error:', err);
    showToast('Application failed to load. Please refresh and try again.', 'error');
  }
}

/**
 * Injects the sidebar and top navigation bar HTML into the slot divs.
 * The HTML references IDs that portal.js bindings expect (sidebar-toggle-btn,
 * btn-profile-toggle, btn-notif-toggle, notif-count-badge, etc.).
 */
function renderNavigation() {
  const sidebarSlot = document.getElementById('sidebar-slot');
  const navbarSlot = document.getElementById('navbar-slot');
  if (!sidebarSlot || !navbarSlot) return;

  const isSuperAdmin = role === 'super-admin';
  const isSecretary = role === 'secretary';
  const isAdmin = isSuperAdmin || isSecretary;
  // Patients get the patient shell; clinic staff share the staff shell.
  const isStaffShell = isAdmin;
  const canManageAvailability = isSuperAdmin;
  const searchPlaceholder = isAdmin
    ? 'Search appointments, patients, services…'
    : 'Search my appointments, services, dentists…';
  const fullName = currentUser.full_name || 'User';
  const firstName = fullName.split(' ')[0] || 'User';

  // ---------- Sidebar ----------
  // Shared icon markup helpers keep every nav item visually distinct.
  const icon = (paths, extra = '') =>
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + extra + '>' + paths + '</svg>';

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18"></path><rect x="8" y="13" width="3" height="3" rx="0.4"></rect>',
    calendarPlus: '<rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18"></path><path d="M12 12v5M9.5 14.5h5"></path>',
    patients: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.47M16 3.13a4 4 0 0 1 0 7.75"></path>',
    clipboardPulse: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1"></rect><path d="M8 13h2l1.5-3 2 6L15 13h2"></path>',
    checkCircle: '<circle cx="12" cy="12" r="9"></circle><path d="m8.5 12.5 2.5 2.5 4.5-5"></path>',
    briefcase: '<rect x="3" y="7" width="18" height="14" rx="2"></rect><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2"></path>',
    clockCalendar: '<path d="M21 10V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6"></path><path d="M8 2v4M16 2v4M3 9h18"></path><circle cx="17.5" cy="17.5" r="4.5"></circle><path d="M17.5 15.5v2l1.5 1"></path>',
    barChart: '<line x1="4" y1="20" x2="4" y2="12"></line><line x1="10" y1="20" x2="10" y2="6"></line><line x1="16" y1="20" x2="16" y2="14"></line><line x1="21" y1="20" x2="3" y2="20"></line>',
    shieldUser: '<path d="M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z"></path><circle cx="12" cy="11" r="2"></circle><path d="M8.5 17c.6-1.6 1.9-2.5 3.5-2.5s2.9.9 3.5 2.5"></path>',
    archive: '<path d="M3 4h18v4H3z"></path><path d="M5 8v12h14V8M10 12h4"></path>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"></path>',
    userCircle: '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="10" r="3"></circle><path d="M6.5 19c.8-2.4 2.9-3.8 5.5-3.8s4.7 1.4 5.5 3.8"></path>',
    clipboardList: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1"></rect><path d="M8 12h8M8 16h5"></path>',
    stethoscope: '<path d="M6 4v6a4 4 0 0 0 8 0V4"></path><path d="M4 4h4M12 4h4"></path><path d="M10 14v2a5 5 0 0 0 10 0v-1"></path><circle cx="20" cy="12" r="2"></circle>',
    usersCog: '<circle cx="9" cy="7" r="4"></circle><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"></path><circle cx="18.5" cy="16.5" r="2.5"></circle><path d="M18.5 13v1M18.5 19v1M15.5 16.5h1M20.5 16.5h1"></path>',
    settings: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.7.35l-.06.05h-3.4l-.04-.08a1.7 1.7 0 0 0-1.45-1.03l-.08-.01-1.7-2.94.05-.07a1.7 1.7 0 0 0-.18-1.76L9.4 14v-4l.06-.05a1.7 1.7 0 0 0 .18-1.76l-.05-.07 1.7-2.94.08-.01a1.7 1.7 0 0 0 1.45-1.03l.04-.08h3.4l.06.05a1.7 1.7 0 0 0 1.7.35l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 9l.06.05v4z"></path>',
  };

  const navItem = (view, label, iconPath, { active = false, badge = '', accent = false } = {}) => `
          <li>
            <a href="#" class="nav-link${active ? ' active' : ''}${accent ? ' nav-link-accent' : ''}" data-view="${view}">
              ${icon(iconPath)}
              <span class="nav-link-label">${label}</span>
              ${badge}
            </a>
          </li>`;

  const badgeSpan = (id, title) =>
    `<span class="nav-badge" id="${id}" title="${title}" hidden>0</span>`;

  const patientSidebar = `
      <nav class="sidebar-nav" aria-label="Main navigation">
        <div class="nav-group">
          <p class="nav-section-label" id="nav-section-patient-menu">Patient Menu</p>
          <ul aria-labelledby="nav-section-patient-menu">
${navItem('patient-home', 'Dashboard', ICONS.dashboard, { active: true })}
${navItem('patient-book', 'Book Appointment', ICONS.calendarPlus, { accent: true })}
${navItem('patient-appointments', 'My Visits &amp; Records', ICONS.clipboardList)}
${navItem('patient-services', 'Services', ICONS.briefcase)}
${navItem('patient-dentists', 'Dentists', ICONS.stethoscope)}
${navItem('patient-settings', 'Settings', ICONS.settings)}
          </ul>
        </div>
      </nav>
      <div class="sidebar-footer sidebar-clinic-card" aria-label="Clinic hours and contact">
        <p class="sidebar-clinic-card__label">Clinic Hours &amp; Contact</p>
        <p class="sidebar-clinic-card__hours">
          <span data-clinic="hours-days">Mon–Sat</span><br>
          <strong data-clinic="hours">8:00 AM – 5:00 PM</strong>
        </p>
        <p class="sidebar-clinic-card__line">
          <a data-clinic="phone-link" href="tel:09066636112">09066636112</a>
        </p>
        <p class="sidebar-clinic-card__address" data-clinic="address">73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite</p>
      </div>`;

  const adminSidebar = `
      <nav class="sidebar-nav" aria-label="Main navigation">
        <div class="nav-group">
          <p class="nav-section-label" id="nav-section-ops">Daily Operations</p>
          <ul aria-labelledby="nav-section-ops">
${navItem('admin-dashboard', 'Dashboard', ICONS.dashboard, { active: true })}
${navItem('admin-appointments', 'Appointments', ICONS.calendar, { badge: badgeSpan('nav-badge-pending', 'Pending appointments awaiting approval') })}
${navItem('admin-patients', 'Patients', ICONS.patients)}
${navItem('admin-records', 'Dental Records', ICONS.clipboardPulse)}
${navItem('admin-followups', 'Follow-ups', ICONS.checkCircle, { badge: badgeSpan('nav-badge-followups-due', 'Follow-ups due today') })}
${navItem('admin-transactions', 'Transactions', ICONS.briefcase)}
${isSecretary ? navItem('admin-activity', 'Activity Log', ICONS.activity) : ''}
          </ul>
        </div>
        ${isSuperAdmin ? `<div class="nav-group">
          <p class="nav-section-label" id="nav-section-setup">Clinic Setup</p>
          <ul aria-labelledby="nav-section-setup">
${navItem('admin-services', 'Services', ICONS.briefcase)}
${canManageAvailability ? navItem('admin-dentists', 'Dentist Schedules', ICONS.clockCalendar) : ''}
          </ul>
        </div>` : ''}
        ${isSuperAdmin ? `
        <div class="nav-group">
          <p class="nav-section-label" id="nav-section-system">System &amp; Audit</p>
          <ul aria-labelledby="nav-section-system">
${navItem('admin-reports', 'Reports', ICONS.barChart)}
${navItem('admin-users', 'Users &amp; Roles', ICONS.usersCog)}
${navItem('admin-archives', 'Archived Records', ICONS.archive)}
${navItem('admin-activity', 'Activity Log', ICONS.activity)}
          </ul>
        </div>` : ''}
      </nav>`;

  const accountItems = `        <div class="navbar-item">
          <button type="button" class="btn-icon btn-notif-toggle" id="btn-notif-toggle" aria-label="Notifications" aria-controls="notif-dropdown-panel" aria-expanded="false">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
            <span id="notif-count-badge" class="badge-count hidden" aria-hidden="true">0</span>
          </button>
          <div id="notif-dropdown-panel" class="dropdown-panel dropdown-right notif-popover hidden" role="region" aria-labelledby="notif-dropdown-heading" aria-hidden="true">
            <div class="dropdown-header notif-popover-header">
              <h3 id="notif-dropdown-heading">Notifications</h3>
            </div>
            <ul id="notif-list-container" class="dropdown-list notif-list">
              <li class="empty-list-text">No new notifications.</li>
            </ul>
            <div class="notif-popover-footer">
              <button type="button" class="btn btn-outline" id="btn-mark-all-read">Mark all as read</button>
            </div>
          </div>
        </div>

        <div class="navbar-item">
          <button type="button" class="profile-menu-toggle" id="btn-profile-toggle" aria-label="Open account menu" aria-expanded="false">
            <span class="profile-menu-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c.4-3.5 2.7-5.5 7-5.5s6.6 2 7 5.5"></path></svg></span>
            <span class="profile-menu-name">${escapeHtml(fullName)}</span>
            <svg class="profile-menu-chevron" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
          </button>
          <div id="profile-dropdown-panel" class="dropdown-panel dropdown-right profile-dropdown-card hidden" role="region" aria-label="Account options" aria-hidden="true">
            <div class="profile-dropdown-heading">
              <span class="profile-dropdown-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c.4-3.5 2.7-5.5 7-5.5s6.6 2 7 5.5"></path></svg></span>
              <span class="profile-dropdown-identity"><strong>${escapeHtml(fullName)}</strong><span>${role === 'super-admin' ? 'Super Admin' : role === 'secretary' ? 'Secretary' : 'Patient'}</span></span>
            </div>
            <a href="#" class="profile-dropdown-item" data-view-target="profile"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"></circle><path d="M4 21c.5-4.2 3.2-6.5 8-6.5s7.5 2.3 8 6.5"></path></svg><span>View Profile</span></a>
            ${isAdmin ? '<a href="#" class="profile-dropdown-item" data-view-target="settings"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.7.35l-.06.05h-3.4l-.04-.08a1.7 1.7 0 0 0-1.45-1.03l-.08-.01-1.7-2.94.05-.07a1.7 1.7 0 0 0-.18-1.76L9.4 14v-4l.06-.05a1.7 1.7 0 0 0 .18-1.76l-.05-.07 1.7-2.94.08-.01a1.7 1.7 0 0 1 1.45-1.03l.04-.08h3.4l.06.05a1.7 1.7 0 0 0 1.7.35l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 9l.06.05v4z"></path></svg><span>Settings</span></a>' : ''}
            ${role === 'patient' ? '<button type="button" class="profile-dropdown-item" data-navigate="patient-settings"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"></path></svg><span>Settings</span></button>' : ''}
            ${role === 'patient' ? '<button type="button" class="profile-dropdown-item" data-guides-toggle aria-pressed="true"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"></circle><path d="M12 8h.01"></path><path d="M11 12h1v4h1"></path></svg><span data-guides-toggle-label>Show page guides</span></button>' : ''}
            <button type="button" class="profile-dropdown-item profile-dropdown-logout btn-logout-action" id="btn-logout-action"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10 17l5-5-5-5M15 12H3"></path><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"></path></svg><span>Log Out</span></button>
          </div>
        </div>`;

  // ---------- Patient: website-style top navigation (no sidebar) ----------
  if (!isStaffShell) {
    // Soft shadow under the sticky top bar once the page has scrolled.
    if (!window.__brTopbarScrollWatch) {
      window.__brTopbarScrollWatch = true;
      const markScrolled = () => document.getElementById('top-navbar')?.classList.toggle('is-scrolled', window.scrollY > 4);
      window.addEventListener('scroll', markScrolled, { passive: true });
      requestAnimationFrame(markScrolled);
    }
    sidebarSlot.innerHTML = '';
    document.getElementById('app-shell')?.classList.add('app-shell--patient');
    const topLink = (view, label, { active = false, extra = '' } = {}) =>
      '<li><a href="#" class="nav-link' + (active ? ' active' : '') + extra + '" data-view="' + view + '">' + label + '</a></li>';
    navbarSlot.innerHTML = `
    <header class="top-navbar patient-topbar" id="top-navbar">
      <a href="./" class="patient-topbar__brand" aria-label="BR Dental Clinic home">
        <img src="brand-icon-96.png" alt="" width="40" height="40">
        <span><strong data-clinic="name">BR Dental Clinic</strong><small>Patient portal</small></span>
      </a>
      <nav class="patient-nav" id="app-sidebar" aria-label="Main navigation">
        <div class="patient-nav__head"><strong>Menu</strong><button type="button" class="btn-icon" id="sidebar-close-btn" aria-label="Close navigation menu" aria-controls="app-sidebar"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button></div>
        <ul>
${topLink('patient-home', 'Home', { active: true })}
${topLink('patient-services', 'Services')}
${topLink('patient-dentists', 'Dentists')}
${topLink('patient-appointments', 'My Visits &amp; Records')}
${topLink('patient-book', 'Book Appointment', { extra: ' nav-link--book' })}
        </ul>
      </nav>
      <div class="navbar-search patient-topbar__search">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" class="search-icon" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input type="search" id="global-search-input" placeholder="${searchPlaceholder}" aria-label="Search information available to your account" aria-controls="global-search-results" aria-expanded="false" autocomplete="off">
        <div id="global-search-results" class="global-search-results hidden" role="region" aria-label="Search results" aria-live="polite"></div>
      </div>
      <div class="navbar-right patient-topbar__actions">
${accountItems}
        <button type="button" class="btn btn-primary patient-topbar__book" data-navigate="patient-book">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18M12 12v5M9.5 14.5h5"></path></svg>
          <span class="patient-topbar__book-full">Book Appointment</span><span class="patient-topbar__book-short">Book</span>
        </button>
        <button type="button" class="btn-icon navbar-menu-btn" id="sidebar-toggle-btn" aria-label="Open navigation menu" aria-controls="app-sidebar" aria-expanded="false">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>
        </button>
      </div>
    </header>`;
  }

  if (isStaffShell) {
  sidebarSlot.innerHTML = `
    <aside class="sidebar" id="app-sidebar" aria-label="Clinic navigation">
      <div class="sidebar-header">
        <a class="clinic-brand" href="./" aria-label="BR Dental Clinic home">
          <img class="brand-mark" src="brand-icon-96.png" alt="" width="32" height="32">
          <span class="brand-name">BR Dental Clinic</span>
        </a>
        <button type="button" class="btn-icon sidebar-close-btn" id="sidebar-close-btn" aria-label="Close navigation menu" aria-controls="app-sidebar">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      ${isStaffShell ? adminSidebar : patientSidebar}
    </aside>
  `;
  }
  updateSidebarAccessibility();

  // Mobile drawer backdrop: client-rendered so both portals inherit it.
  const shell = document.getElementById('app-shell');
  if (shell && !document.getElementById('sidebar-backdrop')) {
    const backdrop = document.createElement('div');
    backdrop.id = 'sidebar-backdrop';
    backdrop.className = 'sidebar-backdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('aria-hidden', 'true');
    shell.appendChild(backdrop);
  }
  el.sidebarBackdrop = document.getElementById('sidebar-backdrop');

  // ---------- Top Navbar ----------
  if (isStaffShell) navbarSlot.innerHTML = `
    <header class="top-navbar" id="top-navbar">
      <button type="button" class="btn-icon navbar-menu-btn" id="sidebar-toggle-btn" aria-label="Open navigation menu" aria-controls="app-sidebar" aria-expanded="false">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>
      </button>
      <div class="navbar-search">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" class="search-icon" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input type="search" id="global-search-input" placeholder="${searchPlaceholder}" aria-label="Search information available to your account" aria-controls="global-search-results" aria-expanded="false" autocomplete="off">
        <div id="global-search-results" class="global-search-results hidden" role="region" aria-label="Search results" aria-live="polite"></div>
      </div>

      <div class="navbar-right">
${accountItems}
      </div>
    </header>
  `;

  // Re-fetch DOM elements now that they exist
  el.sidebarToggleBtn = document.getElementById('sidebar-toggle-btn');
  el.sidebarCloseBtn = document.getElementById('sidebar-close-btn');
  el.appSidebar = document.getElementById('app-sidebar');
  el.btnProfileToggle = document.getElementById('btn-profile-toggle');
  el.profileDropdownPanel = document.getElementById('profile-dropdown-panel');
  el.btnNotifToggle = document.getElementById('btn-notif-toggle');
  el.notifDropdownPanel = document.getElementById('notif-dropdown-panel');
  el.notifCountBadge = document.getElementById('notif-count-badge');
  el.notifListContainer = document.getElementById('notif-list-container');
}

function renderRoleBasedNav() {
  const isAdmin = role === 'super-admin' || role === 'secretary';
  const secretaryAllowed = ['admin-appointments', 'admin-patients', 'admin-records', 'admin-followups', 'admin-activity', 'admin-transactions', 'admin-reports', 'admin-profile', 'admin-settings'];
  document.querySelectorAll('.nav-link').forEach((link) => {
    const view = link.getAttribute('data-view') || '';
    const li = link.closest('li');
    if (!li) return;
    const isAdminOnly = view.startsWith('admin-');
    if (isAdminOnly && !isAdmin) li.style.display = 'none';
    else if (role === 'secretary' && !secretaryAllowed.includes(view)) li.style.display = 'none';
    else if (!isAdminOnly && isAdmin && view.startsWith('patient-')) li.style.display = 'none';
    else li.style.display = '';
  });
  if (role === 'patient') document.querySelector('[data-view-target="settings"]')?.remove();
  const profileDescription = document.querySelector('#view-admin-profile .page-header p');
  if (profileDescription && role === 'secretary') profileDescription.textContent = 'Your Secretary account details.';
  const profileSecurityCopy = document.querySelector('#view-admin-profile [aria-labelledby="admin-profile-security-heading"] .text-sub');
  if (profileSecurityCopy && role === 'secretary') profileSecurityCopy.textContent = 'Two-factor authentication is required for your Secretary sign-in. Manage your authenticator settings from Settings.';
  const settingsDescription = document.querySelector('#view-admin-settings .page-header p');
  if (settingsDescription && role === 'secretary') settingsDescription.textContent = 'Manage your account security settings.';
  document.querySelectorAll('#view-admin-settings .secretary-hidden-setting').forEach((section) => {
    section.hidden = role === 'secretary';
  });
  // Hide a section header when every item inside its group is hidden.
  document.querySelectorAll('.nav-group').forEach((group) => {
    const items = group.querySelectorAll('li');
    const anyVisible = Array.from(items).some((li) => li.style.display !== 'none');
    group.hidden = items.length > 0 && !anyVisible;
  });
  const fullName = currentUser.full_name || '';
  const pName = document.getElementById('profile-fullname');
  const aName = document.getElementById('admin-profile-name');
  const aEmail = document.getElementById('admin-profile-email');
  const aRole = document.getElementById('admin-profile-role');
  const pEmail = document.getElementById('profile-email');
  if (pName) pName.value = fullName;
  if (aName) aName.value = fullName;
  if (aEmail) aEmail.value = currentUser.email || '';
  if (aRole) aRole.value = currentUser.role === 'super-admin' ? 'Super Admin' : currentUser.role === 'secretary' ? 'Secretary' : (currentUser.role || '');
  if (pEmail) pEmail.value = currentUser.email || '';
}

/** Show/hide a sidebar count pill from a live number. */
function setNavBadge(id, count) {
  const badge = document.getElementById(id);
  if (!badge) return;
  const n = Number(count) || 0;
  badge.hidden = n <= 0;
  badge.textContent = String(n);
}

/**
 * Refresh live sidebar pills: Pending appointments + follow-ups due today.
 * Safe to call after any appointment/follow-up mutation.
 */
async function refreshSidebarBadges() {
  if (role !== 'super-admin') return;
  try {
    const [statsRes, followupsRes] = await Promise.all([
      api.get('dashboard/stats.php'),
      api.get('followups.php?status=open'),
    ]);
    if (statsRes.success) setNavBadge('nav-badge-pending', statsRes.data?.pending_requests ?? 0);
    if (followupsRes.success) {
      const today = new Date();
      const todayKey = today.getFullYear() + '-' +
        String(today.getMonth() + 1).padStart(2, '0') + '-' +
        String(today.getDate()).padStart(2, '0');
      const dueToday = (followupsRes.data || []).filter((row) => {
        const due = row.due_date ? String(row.due_date).slice(0, 10) : '';
        return due !== '' && due <= todayKey;
      }).length;
      setNavBadge('nav-badge-followups-due', dueToday);
    }
  } catch { /* badges are non-critical */ }
}

function requestedPortalView() {
  const prefix = role === 'patient' ? 'patient-' : 'admin-';
  const queryView = new URLSearchParams(location.search).get('view') || '';
  const legacyHash = location.hash.startsWith('#view-') ? location.hash.slice(6) : '';
  const value = queryView || legacyHash;
  if (!value) return '';
  return value.startsWith(prefix) ? value : prefix + value;
}

function portalViewUrl(viewId) {
  const prefix = role === 'patient' ? 'patient-' : 'admin-';
  const defaultView = role === 'patient' ? 'patient-home' : 'admin-dashboard';
  const url = new URL(location.href);
  url.hash = '';
  url.search = '';
  if (viewId !== defaultView && viewId.startsWith(prefix)) {
    url.searchParams.set('view', viewId.slice(prefix.length));
  }
  return url.pathname + url.search;
}

async function switchView(targetViewId, { push = true, appointmentSeed = null } = {}) {
  // Coming back to Book after a finished booking starts a fresh request.
  if (targetViewId === 'patient-book' && document.querySelector('#view-patient-book [data-bk-root].is-success')) bookingSteps?.startOver();
  const targetView = document.getElementById('view-' + targetViewId);
  if (!targetView) { showToast('This page is not available yet.', 'error'); return; }
  const secretaryAllowed = ['admin-appointments', 'admin-patients', 'admin-records', 'admin-followups', 'admin-activity', 'admin-transactions', 'admin-reports', 'admin-profile', 'admin-settings'];
  if ((role === 'patient' && !targetViewId.startsWith('patient-'))
      || (role !== 'patient' && !targetViewId.startsWith('admin-'))
      || (role === 'secretary' && !secretaryAllowed.includes(targetViewId))) {
    showToast('This page is not available for your account.', 'error');
    return;
  }
  const profileForm = el.patientProfileForm;
  if (role === 'patient' && targetViewId !== 'patient-profile' && profileForm && !profileForm.classList.contains('hidden') && profileFormIsDirty()) {
    const discard = await confirmModal({ title: 'Discard Profile Changes?', message: 'You have unsaved profile changes. Discard them and leave this page?', danger: true });
    if (!discard) return;
    resetProfileEdit();
  }
  document.querySelectorAll('.page-view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-link').forEach((l) => {
    l.classList.remove('active', 'nav-link-context');
    l.removeAttribute('aria-current');
  });
  targetView.classList.add('active');
  const nextUrl = portalViewUrl(targetViewId);
  if (location.pathname + location.search + location.hash !== nextUrl) {
    history[push ? 'pushState' : 'replaceState'](null, '', nextUrl);
  }
  // Patient: Settings lives in the sidebar; Profile stays in the account dropdown only.
  const navLink = document.querySelector('.nav-link[data-view="' + targetViewId + '"]');
  if (navLink) {
    navLink.classList.add('active');
    navLink.setAttribute('aria-current', 'page');
  }
  closeDropdowns();
  setSidebarOpen(false);
  window.scrollTo({ top: 0, behavior: 'instant' });
  const pageHeading = targetView.querySelector('h1');
  if (pageHeading) {
    pageHeading.setAttribute('tabindex', '-1');
    pageHeading.focus({ preventScroll: true });
  }
  await loadView(targetViewId, appointmentSeed);
  if (targetViewId === 'patient-book' && role === 'patient' && patientBookingDraftEnabled) await restorePatientBookingDraft();

  // Contextual page guide for the active view (admin or patient).
  if (role === 'patient') showPageGuide(targetViewId);
}

// Pages whose data has been requested since the portal opened.
const requestedViews = new Set();

/** Load a page's data. Independent requests go out together. */
async function loadView(viewId, appointmentSeed = null) {
  requestedViews.add(viewId);
  switch (viewId) {
    case 'patient-home': await patientHome.render(renderServices()); break;
    case 'patient-services': await renderServices(); break;
    case 'patient-book': await Promise.all([renderServices(), populateBookingDentist()]); break;
    case 'patient-appointments':
      await Promise.all([renderPatientAppointments(appointmentSeed), renderNotifications()]);
      break;
    case 'patient-profile': await renderPatientProfile(); break;
    case 'patient-settings': await renderPatientSettings(); break;
    case 'patient-dentists': await renderDentists(); break;
    case 'admin-dashboard': await Promise.all([renderDashboardIfRoleAdminOrDoctor(), renderAdminTodayAppointments()]); break;
    case 'admin-appointments': await renderAdminAppointments(); break;
    case 'admin-archives': await renderArchives(); break;
    case 'admin-patients': await renderAdminPatients(); break;
    case 'admin-records': await renderAdminRecords(); break;
    case 'admin-services': await renderAdminServices(); break;
    case 'admin-followups': await renderFollowUps(); break;
    case 'admin-dentists': await renderAdminDentists(); break;
    case 'admin-settings': await renderAdminSettings(); break;
    case 'admin-users': await renderAdminUsers(); break;
    case 'admin-reports': await renderAdminReports(); break;
    case 'admin-activity': await renderActivityLog(); break;
    case 'admin-transactions': await renderTransactions(); break;
  }
}

/**
 * Start loading a page the first time the pointer, finger or keyboard reaches
 * its menu link, so it is ready or nearly ready on the click. Forms are left
 * out: they must only be filled when the page is really opened.
 */
const WARM_DELAY_MS = 60;
const FORM_VIEWS = ['patient-book', 'patient-profile', 'patient-settings', 'admin-settings', 'admin-reports'];
let warmTimer = 0;

function warmView(event) {
  const viewId = event.target.closest?.('.nav-link[data-view]')?.getAttribute('data-view');
  clearTimeout(warmTimer);
  if (!viewId || requestedViews.has(viewId) || FORM_VIEWS.includes(viewId)) return;
  const load = () => {
    if (requestedViews.has(viewId)) return;
    loadView(viewId).catch((error) => console.error('Early load failed:', error));
  };
  // A pointer passing over the menu is not a choice yet; a press is.
  if (event.type === 'pointerdown') load();
  else warmTimer = setTimeout(load, WARM_DELAY_MS);
}

// ---------- Feature modules (services / dentists / dashboard) --------------
// servicesApi is assigned above (after bookingApi) so catalog getters work.

const dentistsApi = createDentists({
  el,
  updateBookingSummary: () => bookingApi.updateBookingSummary(),
});

const dashboardApi = createDashboard({
  el,
  getRole: () => role,
});

async function renderServices() { await servicesApi.renderServices(); }
const patientHome = createPatientHome({
  getUser: () => currentUser,
  getCatalog: () => servicesApi.getCatalog(),
  loadServices: () => renderServices(),
  onBookService: async (serviceId) => {
    await switchView('patient-book');
    if (el.bookServiceSelect) {
      el.bookServiceSelect.value = String(serviceId);
      el.bookServiceSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  },
  navigate: (view) => switchView(view),
});
async function renderAdminServices() { await servicesApi.renderAdminServices(); }
function renderServiceCards() { servicesApi.renderServiceCards(); }
async function renderDentists() { await dentistsApi.renderDentists(); }
async function populateBookingDentist() { await dentistsApi.populateBookingDentist(); }
async function renderDashboardIfRoleAdminOrDoctor() { await dashboardApi.renderDashboardIfRoleAdminOrDoctor(); }
async function renderAdminPatients() { await dashboardApi.renderAdminPatients(); }
async function showPatientProfileModal(id) { await dashboardApi.showPatientProfileModal(id); }
async function openServiceForm(service) { await servicesApi.openServiceForm(service); }

// ---------- Activity log -------------------------------------------------
async function renderAdminReports() {
  // Default the range to the current month so the page is never blank.
  const fromInput = document.getElementById('report-from');
  const toInput = document.getElementById('report-to');
  const today = new Date().toISOString().slice(0, 10);
  if (fromInput && !fromInput.value) fromInput.value = today.slice(0, 8) + '01';
  if (toInput && !toInput.value) toInput.value = today;
  await renderReport();
}

async function renderAdminSettings() {
  if (role === 'secretary') return;
  const [clinicRes, scheduleRes] = await Promise.all([
    api.get('settings/clinic.php'),
    api.get('schedules/clinic.php'),
  ]);
  if (!clinicRes.success) showToast(clinicRes.message || 'Failed to load clinic details.', 'error');
  else {
    const phone = document.getElementById('admin-setting-phone');
    const address = document.getElementById('admin-setting-address');
    if (phone) phone.value = clinicRes.data.phone_number || '';
    if (address) address.value = clinicRes.data.address || '';
  }
  if (!scheduleRes.success) showToast(scheduleRes.message || 'Failed to load clinic hours.', 'error');
  else {
    const days = document.getElementById('sched-days');
    const hours = document.getElementById('sched-hours');
    if (days) days.value = scheduleRes.data.operating_days || '';
    if (hours) hours.value = scheduleRes.data.operating_hours || '';
  }
  await renderAdminIpList();
}

/** Staff: reveal the authenticator setup key for a new phone. */
function bindMfaRecoveryControls() {
  const codeInput = () => document.getElementById('mfa-regen-code');
  const readCode = () => {
    const input = codeInput();
    const code = (input?.value || '').trim();
    if (!/^\d{6}$/.test(code)) {
      showToast('Enter the current 6-digit code from your authenticator app.', 'error');
      input?.focus();
      return null;
    }
    return code;
  };

  // Reveal TOTP setup key so the admin can move to a new phone.
  document.getElementById('btn-show-totp-secret')?.addEventListener('click', async () => {
    const code = readCode();
    if (!code) return;
    const res = await api.post('auth/mfa-recovery.php', { totp_code: code, action: 'show_setup_key' });
    if (!res.success) {
      showToast(res.message || 'Could not show the setup key.', 'error');
      return;
    }
    const input = codeInput();
    if (input) input.value = '';
    const secretEl = document.getElementById('mfa-totp-secret');
    const accountEl = document.getElementById('mfa-totp-account');
    const panel = document.getElementById('mfa-totp-secret-panel');
    if (secretEl) secretEl.textContent = res.data?.secret || '';
    if (accountEl) accountEl.textContent = res.data?.account || '';
    panel?.classList.remove('hidden');
    panel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast('Setup key shown — add it on your new phone.');
  });

  document.getElementById('btn-copy-totp-secret')?.addEventListener('click', async () => {
    const secret = document.getElementById('mfa-totp-secret')?.textContent || '';
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      showToast('Setup key copied.');
    } catch {
      showToast('Copy failed — select the key manually.', 'error');
    }
  });
}

function bindEvents() {
  bindPatientAppointmentActions(el.patientAppointmentsTbody, {
    reschedule: (id, date) => window.rescheduleApt(id, date),
    cancel: (id) => window.cancelApt(id),
  });

  // The navigation is injected after this module loads, so resolve its controls now.
  const sidebarToggleBtn = document.getElementById('sidebar-toggle-btn');
  const appSidebar = document.getElementById('app-sidebar');
  const btnProfileToggle = document.getElementById('btn-profile-toggle');
  const profileDropdownPanel = document.getElementById('profile-dropdown-panel');
  const btnNotifToggle = document.getElementById('btn-notif-toggle');
  const notifDropdownPanel = document.getElementById('notif-dropdown-panel');
  const markAllReadButton = document.getElementById('btn-mark-all-read');
  const searchInput = document.getElementById('global-search-input');
  const searchResults = document.getElementById('global-search-results');
  let searchTimer;
  const scheduleForm = document.getElementById('schedule-settings-form');
  const clinicInfoForm = document.getElementById('admin-clinic-info-form');
  bindMfaRecoveryControls();

  bindAdminIp();

  appointmentsApi.bindAdminAppointmentFilters();
  servicesApi.bindServiceCards();
  window.addEventListener('storage', async (event) => {
    if (event.key !== 'br-dental-service-catalog-updated') return;
    await renderServices();
    if (role === 'patient') await patientHome.renderHomeServices();
  });
  dashboardApi.bindDashboard();
  // Reports buttons are wired by modules/reports.js.
  initReports();
  initFollowUps();
  initTransactions({ getRole: () => role });
  if (role === 'patient') initPageGuides();
  // Live sidebar pills (Pending / due-today follow-ups) after CRM mutations.
  document.addEventListener('nav-badges-refresh', () => { refreshSidebarBadges(); });
  // The Dental Record page lives in modules/records.js.
  initRecords({ role, showPatientProfile: (id) => showPatientProfileModal(id) });
  // Availability (weekly hours + days off) lives in modules/availability.js.
  initAvailability({ getRole: () => role });
  // Profile + settings pages live in modules/profile.js.
  initProfile({
    getRole: () => role,
    onUserUpdated: (user) => {
      currentUser.full_name = user.full_name;
      if (user.email) currentUser.email = user.email;
    },
  });
  const printReportButton = document.getElementById('btn-print-report');
  if (printReportButton) printReportButton.addEventListener('click', () => {
    // Printing is a view action; confirm first like every other action.
    confirmModal({
      title: 'Print report?',
      message: 'This opens your browser print dialog for the report currently shown.',
      confirmLabel: 'Print',
    }).then((ok) => { if (ok) window.print(); });
  });
  const exportCsvButton = document.getElementById('btn-export-csv');
  if (exportCsvButton) exportCsvButton.addEventListener('click', () => {
    const from = document.getElementById('report-from')?.value || '';
    const to = document.getElementById('report-to')?.value || '';
    const type = document.getElementById('report-type')?.value || 'appointments';
    if (!from || !to) { showToast('Choose both a start date and an end date.', 'error'); return; }
    if (from > to) { showToast('The start date must be on or before the end date.', 'error'); return; }
    confirmModal({
      title: 'Export this report to Excel?',
      message: 'A locked Excel workbook (.xlsx) for ' + from + ' to ' + to + ' will be downloaded. It opens read-only: cells cannot be edited.',
      confirmLabel: 'Download Excel',
    }).then((ok) => {
      if (!ok) return;
      const query = new URLSearchParams({ from, to, type });
      // A temporary anchor is more reliable than location.assign: it never
      // navigates away from the page and survives pop-blocking.
      const link = document.createElement('a');
      link.href = new URL('api/reports/export.php?' + query.toString(), document.baseURI).href;
      link.setAttribute('download', '');
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast('Your Excel download has started.');
    });
  });
  const exportPdfButton = document.getElementById('btn-export-pdf');
  if (exportPdfButton) exportPdfButton.addEventListener('click', async () => {
    const from = document.getElementById('report-from')?.value || '';
    const to = document.getElementById('report-to')?.value || '';
    const type = document.getElementById('report-type')?.value || 'appointments';
    if (!from || !to) { showToast('Choose both a start date and an end date.', 'error'); return; }
    if (from > to) { showToast('The start date must be on or before the end date.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Export this report as PDF?', message: 'A print-ready PDF for ' + from + ' to ' + to + ' will be downloaded. Editing and copying are restricted.', confirmLabel: 'Download PDF' });
    if (!confirmed) return;
    const link = document.createElement('a');
    link.href = new URL('api/reports/export-pdf.php?' + new URLSearchParams({ from, to, type }), document.baseURI).href;
    link.download = '';
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast('Your PDF download has started.');
  });
  // The create-account button is wired once by initUsers() below.

  // Activity log wiring lives in modules/activity.js.
  initActivityLog();

  if (scheduleForm) scheduleForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const operating_days = document.getElementById('sched-days').value.trim();
    const operating_hours = document.getElementById('sched-hours').value.trim();
    const res = await api.post('schedules/clinic.php', { operating_days, operating_hours });
    if (res.success) showToast('Operating hours saved.');
    else showToast(res.message || 'Failed to save operating hours.', 'error');
  });
  if (clinicInfoForm) clinicInfoForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const phone_number = document.getElementById('admin-setting-phone').value.trim();
    const address = document.getElementById('admin-setting-address').value.trim();
    const res = await api.post('settings/clinic.php', { phone_number, address });
    if (res.success) showToast('Clinic details saved.');
    else showToast(res.message || 'Failed to save clinic details.', 'error');
  });
  /**
   * Single source of truth for the mobile navigation drawer: class, backdrop,
   * body scroll lock and ARIA state all move together so they cannot drift.
   * (Defined at module scope below so switchView() can close it too.)
   */
  if (sidebarToggleBtn && appSidebar) sidebarToggleBtn.addEventListener('click', () => {
    setSidebarOpen(!appSidebar.classList.contains('show-sidebar'));
  });
  const sidebarCloseBtn = document.getElementById('sidebar-close-btn');
  if (sidebarCloseBtn) sidebarCloseBtn.addEventListener('click', () => setSidebarOpen(false));
  const sidebarBackdrop = document.getElementById('sidebar-backdrop');
  if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));
  window.addEventListener('resize', () => {
    // Resizing back to desktop must not leave a drawer state or backdrop behind.
    if (!window.matchMedia(navDrawerQuery()).matches) setSidebarOpen(false);
    updateSidebarAccessibility();
  });
  ['pointerover', 'pointerdown', 'focusin'].forEach((name) => document.addEventListener(name, warmView, { passive: true }));
  document.querySelectorAll('.nav-link').forEach((link) => {
    link.addEventListener('click', (e) => { e.preventDefault(); switchView(link.getAttribute('data-view')); });
  });
  document.querySelectorAll('[data-navigate]').forEach((button) => {
    button.addEventListener('click', () => switchView(button.getAttribute('data-navigate')));
  });
  document.addEventListener('click', async (event) => {
    const routeLink = event.target.closest('[data-portal-route]');
    if (!routeLink) return;
    event.preventDefault();
    await switchView(routeLink.getAttribute('data-portal-route'));
    const dentistId = routeLink.getAttribute('data-book-dentist-id');
    if (dentistId && !dentistsApi.selectDentistForBooking(dentistId)) {
      showToast('That dentist is no longer available. Please choose another dentist.', 'error');
    }
  });
  document.querySelectorAll('.btn-logout-action').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const confirmed = await confirmModal({ title: 'Log Out', message: 'Are you sure you want to log out?', danger: true });
      if (!confirmed) return;
      await api.post('auth/logout.php');
      // Forget any unfinished booking in this tab.
      clearPatientBookingFormDraftForUser(currentUser?.id);
      clearGuestBookingDraft();
      window.location.replace(new URL('./login', document.baseURI).href);
    });
  });
  if (btnProfileToggle) btnProfileToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = profileDropdownPanel.classList.contains('hidden');
    profileDropdownPanel.classList.toggle('hidden');
    profileDropdownPanel.setAttribute('aria-hidden', String(!willOpen));
    btnProfileToggle.setAttribute('aria-expanded', String(willOpen));
    notifDropdownPanel.classList.add('hidden');
    notifDropdownPanel.setAttribute('aria-hidden', 'true');
    btnNotifToggle.setAttribute('aria-expanded', 'false');
  });
  if (btnNotifToggle) btnNotifToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = notifDropdownPanel.classList.contains('hidden');
    notifDropdownPanel.classList.toggle('hidden', !willOpen);
    notifDropdownPanel.setAttribute('aria-hidden', String(!willOpen));
    btnNotifToggle.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) renderNotifications();
    profileDropdownPanel.classList.add('hidden');
    profileDropdownPanel.setAttribute('aria-hidden', 'true');
    btnProfileToggle.setAttribute('aria-expanded', 'false');
  });
  if (searchInput) searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const query = searchInput.value;
    if (query.trim().length < 2) {
      if (searchResults) { searchResults.classList.add('hidden'); searchResults.innerHTML = ''; }
      searchInput.setAttribute('aria-expanded', 'false');
      return;
    }
    searchTimer = setTimeout(() => renderGlobalSearch(query, role), 250);
  });
  if (searchInput) searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && searchResults) {
      searchResults.classList.add('hidden');
      searchInput.setAttribute('aria-expanded', 'false');
    }
    if (event.key === 'ArrowDown' && searchResults && !searchResults.classList.contains('hidden')) {
      const firstResult = searchResults.querySelector('[data-search-view]');
      if (firstResult) { event.preventDefault(); firstResult.focus(); }
    }
    if (event.key === 'Enter' && searchResults && !searchResults.classList.contains('hidden')) {
      const firstResult = searchResults.querySelector('[data-search-view]');
      if (firstResult) firstResult.click();
    }
  });
  if (searchResults) searchResults.addEventListener('keydown', (event) => {
    const results = Array.from(searchResults.querySelectorAll('[data-search-view]'));
    const currentIndex = results.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      searchResults.classList.add('hidden');
      searchInput?.setAttribute('aria-expanded', 'false');
      searchInput?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!results.length) return;
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = (currentIndex + direction + results.length) % results.length;
      results[nextIndex].focus();
    }
  });
  if (searchResults) searchResults.addEventListener('click', (event) => {
    const result = event.target.closest('[data-search-view]');
    if (!result) return;
    event.stopPropagation();
    const target = result.getAttribute('data-search-view');
    if (!isDestinationAvailable(target, role)) {
      closeGlobalSearch();
      return;
    }

    const metaType = result.getAttribute('data-meta-type');
    const metaId = Number(result.getAttribute('data-meta-id'));
    closeGlobalSearch();
    if (searchInput) searchInput.value = '';

    // Super-admin: a patient hit opens that patient's profile modal directly.
    if (role === 'super-admin' && metaType === 'patient' && Number.isInteger(metaId) && metaId > 0) {
      switchView('admin-patients').then(() => showPatientProfileModal(metaId));
      return;
    }

    // Super-admin: a dentist hit opens availability for that dentist.
    if (role === 'super-admin' && metaType === 'dentist' && Number.isInteger(metaId) && metaId > 0) {
      switchView('admin-dentists').then(async () => {
        const select = document.getElementById('avail-dentist-select');
        if (select && Array.from(select.options).some((o) => Number(o.value) === metaId)) {
          select.value = String(metaId);
          select.dispatchEvent(new Event('change'));
        }
      });
      return;
    }

    switchView(target);
  });

  function closeGlobalSearch() {
    if (!searchResults) return;
    searchResults.classList.add('hidden');
    searchResults.innerHTML = '';
    searchInput?.setAttribute('aria-expanded', 'false');
  }

  // Close the panel when clicking outside the search box.
  document.addEventListener('click', (event) => {
    if (!searchInput || !searchResults) return;
    if (searchResults.classList.contains('hidden')) return;
    const wrap = searchInput.closest('.navbar-search');
    if (wrap && wrap.contains(event.target)) return;
    closeGlobalSearch();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const profileIsOpen = profileDropdownPanel && !profileDropdownPanel.classList.contains('hidden');
    const notificationsAreOpen = notifDropdownPanel && !notifDropdownPanel.classList.contains('hidden');
    const sidebarIsOpen = appSidebar && appSidebar.classList.contains('show-sidebar');
    if (!profileIsOpen && !notificationsAreOpen && !sidebarIsOpen) return;
    closeDropdowns();
    if (sidebarIsOpen) setSidebarOpen(false);
    (profileIsOpen ? btnProfileToggle : notificationsAreOpen ? btnNotifToggle : sidebarToggleBtn)?.focus();
  });
  if (markAllReadButton) markAllReadButton.addEventListener('click', async (event) => {
    event.stopPropagation();
    markAllReadButton.disabled = true;
    let markedRead = false;
    try {
      const res = await api.post('notifications/read.php', { mark_all: true });
      if (!res.success) {
        showToast(res.message || 'Could not mark notifications as read.', 'error');
        return;
      }
      markedRead = true;
      await renderNotifications();
      showToast('All notifications marked as read.');
    } finally {
      if (!markedRead) markAllReadButton.disabled = false;
    }
  });
  if (el.notifListContainer) el.notifListContainer.addEventListener('click', async (event) => {
    const notificationButton = event.target.closest('button[data-notification-id]');
    if (!notificationButton) return;
    const notificationId = Number(notificationButton.dataset.notificationId);
    if (!Number.isInteger(notificationId) || notificationId <= 0) return;

    const message = notificationButton.querySelector('.notification-message')?.textContent || '';
    const messageLower = message.toLowerCase();
    let targetView = role === 'patient' ? 'patient-home' : 'admin-dashboard';
    if (messageLower.includes('appointment')) targetView = role === 'patient' ? 'patient-appointments' : 'admin-appointments';
    else if (messageLower.includes('service')) targetView = role === 'patient' ? 'patient-services' : 'admin-services';
    else if (messageLower.includes('record')) targetView = role === 'patient' ? 'patient-profile' : 'admin-records';
    else if (messageLower.includes('patient') && role !== 'patient') targetView = 'admin-patients';
    else if (messageLower.includes('dentist') || messageLower.includes('doctor')) targetView = role === 'patient' ? 'patient-dentists' : 'admin-dentists';
    else if ((messageLower.includes('schedule') || messageLower.includes('clinic')) && role === 'super-admin') targetView = 'admin-settings';
    // Newer notifications name the exact record they are about.
    const linkType = notificationButton.dataset.linkType || '';
    const linkId = Number(notificationButton.dataset.linkId) || 0;
    if (linkId && linkType === 'appointment') targetView = role === 'patient' ? 'patient-appointments' : 'admin-appointments';
    else if (linkId && linkType === 'record') targetView = role === 'patient' ? 'patient-appointments' : 'admin-records';
    // Staff notifications about follow-ups and transactions (sent to secretaries).
    else if (linkId && role !== 'patient' && (linkType === 'followup' || linkType === 'followup_visit')) targetView = 'admin-followups';
    else if (linkId && role !== 'patient' && linkType === 'transaction') targetView = 'admin-transactions';

    // Open the page right away; marking as read is saved in the background and
    // undone on screen if the server refuses it.
    const item = notificationButton.closest('.notification-item');
    const wasUnread = Boolean(item?.classList.contains('is-unread'));
    const unreadContent = item?.innerHTML || '';
    item?.classList.remove('is-unread');
    item?.querySelector('.notification-unread-indicator')?.remove();
    const unreadBadge = el.notifCountBadge;
    if (wasUnread && unreadBadge) {
      const remaining = Math.max(0, (Number(unreadBadge.textContent) || 0) - 1);
      unreadBadge.textContent = String(remaining);
      unreadBadge.classList.toggle('hidden', remaining === 0);
      btnNotifToggle?.setAttribute('aria-label', remaining ? 'Notifications, ' + remaining + ' unread' : 'Notifications');
    }
    api.post('notifications/read.php', { id: notificationId }).then((markedRead) => {
      if (!markedRead.success) {
        if (item && wasUnread) { item.classList.add('is-unread'); item.innerHTML = unreadContent; }
        showToast(markedRead.message || 'Could not mark this notification as read.', 'error');
      }
      // Snapshot state lives in modules/notifications.js; re-fetch updates the list.
      return renderNotifications();
    }).catch((error) => console.error('Notification refresh failed:', error));
    await switchView(targetView);
    if (linkId && (linkType === 'appointment' || linkType === 'record')) {
      // Load the page that holds the record (filters are cleared first), then
      // scroll to it and highlight it for a few seconds.
      if (targetView === 'admin-appointments') await appointmentsApi.focusAdminAppointment(linkId);
      else if (targetView === 'admin-records') await focusAdminRecord(linkId);
      // Patients: wait longer for slow loads, keep the glow through a background
      // refresh of the list, and open a collapsed section that holds the row.
      const found = await focusRow(focusKey(linkType, linkId), role === 'patient'
        ? { wait: 5000, hold: 3000, keepThroughRerender: true, openCollapsed: true }
        : undefined);
      if (!found) showToast('That ' + (linkType === 'record' ? 'record' : 'appointment') + ' is no longer available.', 'info');
    } else if (linkId && targetView === 'admin-followups') {
      await focusFollowUp(linkType, linkId);
      // Follow-up checkups are appointments; their rows are keyed by appointment id.
      const found = await focusRow(focusKey(linkType === 'followup' ? 'followup' : 'appointment', linkId));
      if (!found) showToast('That follow-up is no longer available.', 'info');
    } else if (linkId && targetView === 'admin-transactions') {
      await focusTransaction(linkId);
      const found = await focusRow(focusKey('transaction', linkId));
      if (!found) showToast('That transaction is no longer available.', 'info');
    }
  });
  document.addEventListener('click', closeDropdowns);
  document.querySelectorAll('[data-view-target]').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const target = item.getAttribute('data-view-target');
      const prefix = role !== 'patient' ? 'admin-' : 'patient-';
      switchView(prefix + target);
    });
  });
  // Delegation: admin appointment action buttons (data-id / data-action)
  if (el.adminAppointmentsTbody) {
    el.adminAppointmentsTbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-id][data-action]');
      if (!btn) return;
      const id = btn.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      if (action === 'archive') {
        const confirmed = await confirmModal({ title: 'Move Appointment to Archive', message: 'This appointment will be moved to the archive. You can restore it or permanently delete it later.', danger: true });
        if (!confirmed) return;
        const res = await api.del('users/delete.php', { id: Number(id), table: 'appointments' });
        if (!res.success) { showToast(res.message || 'Could not archive appointment.', 'error'); return; }
        showToast('Appointment moved to archive.');
        refreshSidebarBadges();
        await Promise.all([renderAdminAppointments(), renderAdminTodayAppointments(), renderDashboardIfRoleAdminOrDoctor()]);
        return;
      }
      const statusMap = { approve: 'Approved', complete: 'Completed', cancel: 'Cancelled', 'no-show': 'No-show' };
      const newStatus = statusMap[action];
      if (!newStatus) return;
      const messages = {
        Approved: 'Approve this appointment?',
        Completed: 'Mark this appointment as completed?',
        Cancelled: 'Cancel this appointment?',
        'No-show': 'Mark this appointment as a no-show? The patient did not arrive. This releases the time slot.',
      };
      const confirmed = await confirmModal({
        title: 'Confirm Status Change',
        message: messages[newStatus] || ('Change appointment to "' + newStatus + '"?'),
        danger: action === 'cancel',
      });
      if (!confirmed) return;
      // Loading state: spinner on the clicked action, and every action in the
      // row disabled so a second click cannot send a duplicate request.
      const loadingLabels = { Approved: 'Approving…', Completed: 'Completing…', Cancelled: 'Cancelling…', 'No-show': 'Marking…' };
      const rowButtons = Array.from(btn.closest('tr')?.querySelectorAll('button') || []).filter((other) => other !== btn);
      const rowWasDisabled = rowButtons.map((other) => other.disabled);
      rowButtons.forEach((other) => { other.disabled = true; });
      const stopLoading = setButtonLoading(btn, loadingLabels[newStatus] || 'Working…');
      try {
        const res = await api.patch('appointments/status.php', { id: parseInt(id), status: newStatus });
        if (!res.success) {
          showToast(res.message || 'Failed to update.', 'error');
          return;
        }
        const statusMessage = newStatus === 'No-show' ? 'Appointment marked as no-show.' : 'Appointment ' + newStatus.toLowerCase() + '.';
        showToast(newStatus === 'Approved'
          ? statusMessage + (res.data?.email_status === 'queued' ? ' Patient Gmail notification queued; delivery is not yet confirmed.' : res.data?.email_status === 'no-address' ? ' No patient email address is available for notification.' : ' Patient email notification is not configured, so no email was sent.')
          : statusMessage,
          newStatus === 'Approved' && res.data?.email_status === 'not-configured' ? 'error' : 'success');
        // The status is already saved. Refresh only the visible appointment
        // list and notification badge in the background; a later view entry
        // refreshes dashboards and records on demand.
        Promise.allSettled([renderAdminAppointments(), renderNotifications()]).then((results) => {
          results.filter((result) => result.status === 'rejected').forEach((result) => {
            console.error('Appointment saved, but a portal refresh failed:', result.reason);
          });
        });
        refreshSidebarBadges();
      } catch (error) {
        console.error('Appointment status action failed:', error);
        showToast('Could not update appointment status. Please try again.', 'error');
      } finally {
        stopLoading();
        rowButtons.forEach((other, index) => { other.disabled = rowWasDisabled[index]; });
      }
    });
  }
  // Archive buttons are wired by modules/users.js.
  initUsers({
    onRestored: async () => {
      await Promise.all([renderServices(), renderAdminAppointments(), renderAdminTodayAppointments(), renderAdminRecords()]);
    },
  });
}

window.addEventListener('beforeunload', (event) => {
  if (role === 'patient' && el.patientProfileForm && !el.patientProfileForm.classList.contains('hidden') && profileFormIsDirty()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

function closeDropdowns() {
  if (el.profileDropdownPanel) el.profileDropdownPanel.classList.add('hidden');
  if (el.notifDropdownPanel) el.notifDropdownPanel.classList.add('hidden');
  document.getElementById('profile-dropdown-panel')?.setAttribute('aria-hidden', 'true');
  document.getElementById('notif-dropdown-panel')?.setAttribute('aria-hidden', 'true');
  document.getElementById('btn-profile-toggle')?.setAttribute('aria-expanded', 'false');
  document.getElementById('btn-notif-toggle')?.setAttribute('aria-expanded', 'false');
  document.getElementById('global-search-results')?.classList.add('hidden');
  document.getElementById('global-search-input')?.setAttribute('aria-expanded', 'false');
}
/**
 * Opens or closes the mobile navigation drawer. One caller-owned state: the
 * `.show-sidebar` class, the backdrop, the body scroll lock and ARIA all move
 * together so they cannot drift apart.
 */
/** Width below which the navigation becomes a drawer (the patient top bar collapses earlier). */
function navDrawerQuery() {
  return role === 'patient' ? '(max-width: 1199.98px)' : '(max-width: 991.98px)';
}

function setSidebarOpen(open) {
  const sidebar = document.getElementById('app-sidebar');
  if (!sidebar) return;
  const isMobile = window.matchMedia(navDrawerQuery()).matches;
  const shouldOpen = Boolean(open) && isMobile;
  const wasOpen = sidebar.classList.contains('show-sidebar');
  sidebar.classList.toggle('show-sidebar', shouldOpen);
  const backdrop = document.getElementById('sidebar-backdrop');
  if (backdrop) {
    backdrop.hidden = !shouldOpen;
    backdrop.setAttribute('aria-hidden', String(!shouldOpen));
  }
  document.body.classList.toggle('drawer-open', shouldOpen);
  const toggle = document.getElementById('sidebar-toggle-btn');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(shouldOpen));
    toggle.setAttribute('aria-label', shouldOpen ? 'Close navigation menu' : 'Open navigation menu');
  }
  updateSidebarAccessibility();
  if (shouldOpen) {
    // The drawer only becomes focusable once the open styles have been applied,
    // so wait a frame before moving focus into it.
    requestAnimationFrame(() => sidebar.querySelector('.nav-link')?.focus({ preventScroll: true }));
  } else if (wasOpen && sidebar.contains(document.activeElement)) {
    toggle?.focus({ preventScroll: true });
  }
}

function updateSidebarAccessibility() {
  const sidebar = document.getElementById('app-sidebar');
  const toggle = document.getElementById('sidebar-toggle-btn');
  if (!sidebar) return;
  const isMobile = window.matchMedia(navDrawerQuery()).matches;
  const isOpen = sidebar.classList.contains('show-sidebar');
  const hiddenFromAccessTree = isMobile && !isOpen;
  if (hiddenFromAccessTree && sidebar.contains(document.activeElement)) toggle?.focus();
  sidebar.inert = hiddenFromAccessTree;
  sidebar.setAttribute('aria-hidden', String(hiddenFromAccessTree));
  if (toggle) toggle.setAttribute('aria-expanded', String(isOpen));
}

// Global error handlers — prevent crashes from breaking the page
window.addEventListener('error', (e) => {
  console.error('Global JS error:', e.message, e.filename, e.lineno);
  showToast('An error occurred: ' + e.message, 'error');
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('Unhandled rejection:', e.reason);
  showToast('An error occurred: ' + String(e.reason), 'error');
});

initApp();

// Back/Forward between portal views
window.addEventListener('popstate', async () => {
  const id = requestedPortalView() || (role === 'patient' ? 'patient-home' : role === 'secretary' ? 'admin-appointments' : 'admin-dashboard');
  const current = document.querySelector('.page-view.active')?.id.replace('view-', '');
  if (!id || id === current || !document.getElementById('view-' + id)) return;
  await switchView(id, { push: false });
  const now = document.querySelector('.page-view.active')?.id.replace('view-', '');
  if (now && now !== id) history.replaceState(null, '', portalViewUrl(now));
});

// Page restored from the back/forward cache: hide stale data and re-check the session
window.addEventListener('pageshow', async (event) => {
  if (!event.persisted) return;
  document.documentElement.style.visibility = 'hidden';
  const res = await api.get('auth/me.php');
  if (res.success) {
    setCsrfToken(res.data.csrf_token);
    document.documentElement.style.visibility = '';
  } else {
    window.location.replace(new URL('./login', document.baseURI).href);
  }
});

// Load clinic details for the public-facing blocks on the patient pages.
import { loadClinicInfo } from './clinic-info.js?v=6';
loadClinicInfo();
// Footer copyright year.
document.querySelectorAll('[data-year]').forEach((node) => { node.textContent = String(new Date().getFullYear()); });
