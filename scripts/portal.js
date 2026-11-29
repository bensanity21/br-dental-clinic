// scripts/portal.js - API-driven portal (patient / doctor / super-admin)
// Replaces localStorage demo state with real backend database calls.
// All mutations require confirmModal + go through API endpoints (PDO, prepared statements).

import { api, setCsrfToken } from './api.js?v=8';
import { confirmModal, openModal, closeModal } from './modal.js?v=10';
import { showToast } from './toast.js';
import { setLanguage, t } from './i18n.js?v=6';
import { renderReport, initReports } from './modules/reports.js?v=1';
import { renderActivityLog, initActivityLog } from './modules/activity.js?v=1';
import { renderAdminUsers, openCreateUserModal, renderArchives, initUsers } from './modules/users.js?v=1';

let currentUser = null;
let role = '';

// Views a dentist may open inside the admin shell. Everything else (reports,
// users, archives, settings) stays Super Admin only.
const DOCTOR_ALLOWED_VIEWS = new Set([
  'admin-dashboard',
  'admin-appointments',
  'admin-patients',
  'admin-records',
  'admin-dentists',
]);
let dentistInfo = null;
let serviceCatalog = [];
const servicePageByContainer = new WeakMap();
const SERVICE_PAGE_SIZE = 8;
let knownNotificationIds = null;
let notificationsRequestInFlight = false;
let lastNotificationSnapshot = null;
let patientProfileData = null;
let patientProfileBaseline = null;
let adminApptPage = 1;
let adminRecordsPage = 1;

async function loadSession() {
  const res = await api.get('auth/me.php');
  if (!res.success) return false;
  setCsrfToken(res.data.csrf_token);
  currentUser = res.data.user;
  role = currentUser.role;
  dentistInfo = res.data.dentist || null;
  if (role === 'patient') {
    const languageRes = await api.get('preferences/language.php');
    setLanguage(languageRes.success ? languageRes.data.language_preference : 'en');
  } else {
    setLanguage('en');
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
  bookingForm: document.getElementById('booking-form'),
  patientProfileForm: document.getElementById('patient-profile-form'),
  changePasswordForm: document.getElementById('change-password-form'),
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
  modalBackdrop: document.getElementById('modal-backdrop'),
  toastContainer: document.getElementById('toast-container'),
};

async function initApp() {
  try {
    const ok = await loadSession();
       if (!ok) {
      // Session invalid or expired -> redirect to login
      window.location.replace(new URL('./login.html', document.baseURI).href);
      return;
    }
    const onPatientPage = Boolean(document.getElementById('view-patient-home'));
    if (onPatientPage !== (role === 'patient')) {
      window.location.replace(new URL(role === 'patient' ? './user.html' : './admin.html', document.baseURI).href);
      return;
    }

    renderNavigation(); // Inject sidebar + top navbar HTML
    bindEvents();
    renderRoleBasedNav();
    await renderNotifications();
    startNotificationPolling();
    await renderDashboardIfRoleAdminOrDoctor();
    const activeView = document.querySelector('.page-view.active');
    const requestedView = location.hash.startsWith('#view-') ? location.hash.slice(6) : '';
    const requestedElement = requestedView ? document.getElementById('view-' + requestedView) : null;
    if (requestedElement && ((role === 'patient' && requestedView.startsWith('patient-')) || (role !== 'patient' && requestedView.startsWith('admin-')))) {
          await switchView(requestedView, { push: false });
    } else if (activeView) await switchView(activeView.id.replace('view-', ''), { push: false });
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

  const isAdmin = role === 'super-admin';
  const isDoctor = role === 'doctor';
  // Patients get the patient shell; dentists and the Super Admin share the
  // staff shell and then have individual links filtered by role.
  const isStaffShell = isAdmin || isDoctor;
  // Dentists also manage their own availability, which lives on the dentists page.
  const canManageAvailability = isAdmin || isDoctor;
  const searchPlaceholder = isAdmin
    ? 'Search admin sections...'
    : isDoctor
      ? 'Search your clinic sections...'
      : 'Search your appointments and services...';
  const fullName = currentUser.full_name || 'User';
  const firstName = fullName.split(' ')[0] || 'User';

  // ---------- Sidebar ----------
  sidebarSlot.innerHTML = `
    <aside class="sidebar" id="app-sidebar" aria-label="Clinic navigation">
      <div class="sidebar-header">
        <a class="clinic-brand" href="index.html" aria-label="BR Dental Clinic home">
          <img class="brand-mark" src="brand-icon.png" alt="" width="32" height="32">
          <span class="brand-name">BR Dental Clinic</span>
        </a>
        <button type="button" class="btn-icon sidebar-close-btn" id="sidebar-close-btn" aria-label="Close navigation menu" aria-controls="app-sidebar">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <nav class="sidebar-nav" aria-label="Main navigation">
        <ul>
          <li>
            <a href="#" class="nav-link${!isStaffShell ? ' active' : ''}" data-view="${isStaffShell ? 'admin-dashboard' : 'patient-home'}">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1" ry="1"></rect><rect x="14" y="3" width="7" height="7" rx="1" ry="1"></rect><rect x="14" y="14" width="7" height="7" rx="1" ry="1"></rect><rect x="3" y="14" width="7" height="7" rx="1" ry="1"></rect></svg>
              <span>Dashboard</span>
            </a>
          </li>
          ${!isStaffShell ? `
          <li>
            <a href="#" class="nav-link" data-view="patient-services">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="14" rx="2"></rect><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2"></path></svg>
              <span>Services</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="patient-appointments">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18"></path><rect x="8" y="13" width="3" height="3" rx="0.4"></rect></svg>
              <span>Appointment</span>
            </a>
          </li>
          ` : `
          <li>
            <a href="#" class="nav-link" data-view="admin-appointments">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M8 2v4M16 2v4M3 9h18"></path><rect x="8" y="13" width="3" height="3" rx="0.4"></rect></svg>
              <span>Appointments</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-patients">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.47M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              <span>Patients</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-records">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
              <span>Dental Record</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-services">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="14" rx="2"></rect><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2"></path></svg>
              <span>Services</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-reports">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><line x1="1" y1="1" x2="23" y2="23"></line><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
              <span>Reports</span>
            </a>
          </li>
          `}
          ${canManageAvailability ? `
          <li>
            <a href="#" class="nav-link" data-view="admin-dentists">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>
              <span>Availability</span>
            </a>
          </li>
          ` : ''}
          ${isAdmin ? `
          <li>
            <a href="#" class="nav-link" data-view="admin-users">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.47M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              <span>Users & Roles</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-archives">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 4h18v4H3z"></path><path d="M5 8v12h14V8M10 12h4"></path></svg>
              <span>Archive</span>
            </a>
          </li>
          <li>
            <a href="#" class="nav-link" data-view="admin-activity">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>
              <span>Activity Log</span>
            </a>
          </li>
          ` : ''}
        </ul>
      </nav>

    </aside>
  `;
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
  navbarSlot.innerHTML = `
    <header class="top-navbar" id="top-navbar">
      <button type="button" class="btn-icon navbar-menu-btn" id="sidebar-toggle-btn" aria-label="Open navigation menu" aria-controls="app-sidebar" aria-expanded="false">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>
      </button>
      <div class="navbar-search">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" class="search-icon"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        <input type="search" id="global-search-input" placeholder="${searchPlaceholder}" aria-label="Search information available to your account" aria-controls="global-search-results" aria-expanded="false" autocomplete="off">
        <div id="global-search-results" class="global-search-results hidden" role="region" aria-label="Search results" aria-live="polite"></div>
      </div>

      <div class="navbar-right">
        <div class="navbar-item">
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
              <span class="profile-dropdown-identity"><strong>${escapeHtml(fullName)}</strong><span>${isAdmin ? 'Super Admin' : isDoctor ? 'Doctor' : 'Patient'}</span></span>
            </div>
            <a href="#" class="profile-dropdown-item" data-view-target="profile"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"></circle><path d="M4 21c.5-4.2 3.2-6.5 8-6.5s7.5 2.3 8 6.5"></path></svg><span>View Profile</span></a>
            ${isAdmin
              ? '<a href="#" class="profile-dropdown-item" data-view-target="settings"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.7.35l-.06.05h-3.4l-.04-.08a1.7 1.7 0 0 0-1.45-1.03l-.08-.01-1.7-2.94.05-.07a1.7 1.7 0 0 0-.18-1.76L9.4 14v-4l.06-.05a1.7 1.7 0 0 0 .18-1.76l-.05-.07 1.7-2.94.08-.01a1.7 1.7 0 0 0 1.45-1.03l.04-.08h3.4l.06.05a1.7 1.7 0 0 0 1.7.35l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 9l.06.05v4z"></path></svg><span>Settings</span></a>'
              : '<a href="#" class="profile-dropdown-item" data-view-target="settings"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.7.35l-.06.05h-3.4l-.04-.08a1.7 1.7 0 0 0-1.45-1.03l-.08-.01-1.7-2.94.05-.07a1.7 1.7 0 0 0-.18-1.76L9.4 14v-4l.06-.05a1.7 1.7 0 0 0 .18-1.76l-.05-.07 1.7-2.94.08-.01a1.7 1.7 0 0 0 1.45-1.03l.04-.08h3.4l.06.05a1.7 1.7 0 0 0 1.7.35l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.4 9l.06.05v4z"></path></svg><span>Settings</span></a>'}
            <button type="button" class="profile-dropdown-item profile-dropdown-logout btn-logout-action" id="btn-logout-action"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10 17l5-5-5-5M15 12H3"></path><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7"></path></svg><span>Log Out</span></button>
          </div>
        </div>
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
  const isAdmin = role === 'super-admin';
  document.querySelectorAll('.nav-link').forEach((link) => {
    const view = link.getAttribute('data-view') || '';
    const li = link.closest('li');
    if (!li) return;
    if (role === 'doctor') {
      // Dentists only get the views in their allow-list.
      li.style.display = DOCTOR_ALLOWED_VIEWS.has(view) ? '' : 'none';
      return;
    }
    const isAdminOnly = view.startsWith('admin-');
    if (isAdminOnly && !isAdmin) li.style.display = 'none';
  });
  const fullName = currentUser.full_name || '';
  const pName = document.getElementById('profile-fullname');
  const aName = document.getElementById('admin-profile-name');
  const pEmail = document.getElementById('profile-email');
  if (pName) pName.value = fullName;
  if (aName) aName.value = fullName;
  if (pEmail) pEmail.value = currentUser.email || '';
}

async function switchView(targetViewId, { push = true } = {}) {
  const targetView = document.getElementById('view-' + targetViewId);
  if (!targetView) { showToast('This page is not available yet.', 'error'); return; }
  if ((role === 'patient' && !targetViewId.startsWith('patient-')) || (role !== 'patient' && !targetViewId.startsWith('admin-'))) {
    showToast('This page is not available for your account.', 'error');
    return;
  }
  // Dentists reach the admin shell but only the views they own.
  if (role === 'doctor' && !DOCTOR_ALLOWED_VIEWS.has(targetViewId)) {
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
  if (location.hash !== '#view-' + targetViewId) history[push ? 'pushState' : 'replaceState'](null, '', '#view-' + targetViewId);
  const patientNavParent = {
    'patient-book': 'patient-appointments',
    'patient-profile': 'patient-home',
    'patient-settings': 'patient-home',
  };
  const activeNavTarget = role === 'patient' ? (patientNavParent[targetViewId] || targetViewId) : targetViewId;
  const navLink = document.querySelector('.nav-link[data-view="' + activeNavTarget + '"]');
  if (navLink) {
    navLink.classList.add('active');
    const isContextFallback = targetViewId !== activeNavTarget;
    if (isContextFallback) navLink.classList.add('nav-link-context');
    navLink.setAttribute('aria-current', isContextFallback ? 'location' : 'page');
  }
  closeDropdowns();
  setSidebarOpen(false);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const pageHeading = targetView.querySelector('h1');
  if (pageHeading) {
    pageHeading.setAttribute('tabindex', '-1');
    pageHeading.focus({ preventScroll: true });
  }
  switch (targetViewId) {
    case 'patient-home':
      await renderServices();
      await renderDentists();
      break;
    case 'patient-services': await renderServices(); break;
    case 'patient-book': await renderServices(); await populateBookingDentist(); break;
    case 'patient-appointments': await renderPatientAppointments(); break;
    case 'patient-profile': await renderPatientProfile(); break;
    case 'patient-settings': await renderPatientSettings(); break;
    case 'patient-dentists': await renderDentists(); break;
    case 'admin-dashboard': await renderDashboardIfRoleAdminOrDoctor(); await renderAdminTodayAppointments(); break;
    case 'admin-appointments': await renderAdminAppointments(); break;
    case 'admin-archives': await renderArchives(); break;
    case 'admin-patients': await renderAdminPatients(); break;
    case 'admin-records': await renderAdminRecords(); break;
    case 'admin-services': await renderAdminServices(); break;
    case 'admin-dentists': await renderAdminDentists(); break;
    case 'admin-settings': await renderAdminSettings(); break;
    case 'admin-users': await renderAdminUsers(); break;
    case 'admin-reports': await renderAdminReports(); break;
    case 'admin-activity': await renderActivityLog(); break;
  }
}

async function renderServices() {
  // Admins see every service (including inactive); patients only see active ones.
  const isAdminView = el.adminServiceCards !== null && el.adminServiceCards !== undefined;
  const endpoint = isAdminView ? 'services/manage.php' : 'services/list.php';
  const res = await api.get(endpoint);
  if (!res.success) { showToast('Failed to load services.', 'error'); return; }
  serviceCatalog = res.data || [];
  renderServiceCards();
  if (el.bookServiceSelect) {
    // Never offer an inactive service in the booking form.
    el.bookServiceSelect.innerHTML = '<option value="">-- Choose a Service --</option>' +
      serviceCatalog
        .filter((s) => !isAdminView || Number(s.is_active) !== 0)
        .map((s) => '<option value="' + Number(s.id) + '">' + escapeHtml(s.service_name) + '</option>').join('');
    updateBookingSummary();
  }
}

function serviceIllustration(name) {
  const normalized = String(name || '').toLowerCase();
  if (normalized.includes('clean') || normalized.includes('prophy')) return 'assets/services/cleaning.svg';
  if (normalized.includes('extract') || normalized.includes('molar')) return 'assets/services/extraction.svg';
  if (normalized.includes('fill') || normalized.includes('composite')) return 'assets/services/filling.svg';
  if (normalized.includes('whiten')) return 'assets/services/whitening.svg';
  if (normalized.includes('root canal')) return 'assets/services/root-canal.svg';
  if (normalized.includes('denture')) return 'assets/services/dentures.svg';
  if (normalized.includes('crown')) return 'assets/services/crown.svg';
  if (normalized.includes('fluoride')) return 'assets/services/fluoride.svg';
  if (normalized.includes('ortho') || normalized.includes('brace')) return 'assets/services/braces.svg';
  return 'assets/services/general-care.svg';
}

function renderServiceCards() {
  const formatServicePrice = (price) => {
    const amount = Number(price);
    return Number.isFinite(amount)
      ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
      : '₱0';
  };
  const renderCards = (container, admin = false) => {
    if (!container) return;
    if (!serviceCatalog.length) {
      container.innerHTML = '<p class="service-cards-empty">No services are currently available.</p>';
      return;
    }
    const page = servicePageByContainer.get(container) || 1;
    const pageSize = SERVICE_PAGE_SIZE;
    const pageCount = Math.max(1, Math.ceil(serviceCatalog.length / pageSize));
    const safePage = Math.min(page, pageCount);
    servicePageByContainer.set(container, safePage);
    const firstItemIndex = (safePage - 1) * pageSize;
    const visibleServices = serviceCatalog.slice(firstItemIndex, safePage * pageSize);
    container.innerHTML = visibleServices.map((service) => {
      const name = escapeHtml(service.service_name || 'Dental service');
      const image = service.image_url || service.image_path || serviceIllustration(service.service_name);
      const minutes = Number(service.duration_minutes);
      const durationText = Number.isFinite(minutes) && minutes > 0
        ? (minutes >= 60
            ? (minutes % 60 === 0 ? (minutes / 60) + ' hr' : Math.floor(minutes / 60) + ' hr ' + (minutes % 60) + ' min')
            : minutes + ' min')
        : '';
      const inactive = admin && Number(service.is_active) === 0;
      const actions = admin
        ? '<div class="service-card-actions"><button type="button" class="btn btn-soft" data-service-edit="' + Number(service.id) + '">Edit</button>' +
          '<button type="button" class="icon-action-button icon-action-danger" data-service-delete="' + Number(service.id) + '" aria-label="Delete ' + name + '" title="Delete service"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path></svg></button></div>'
        : '<button type="button" class="btn btn-primary service-book-button" data-service-book="' + Number(service.id) + '" aria-label="Book an appointment for ' + name + '">Book an Appointment</button>';
      return '<article class="service-card' + (inactive ? ' service-card-inactive' : '') + '">' +
        '<img class="service-card-image" src="' + escapeHtml(image) + '" alt="Illustration for ' + name + '" loading="lazy">' +
        '<div class="service-card-content">' +
        (inactive ? '<span class="status-tag status-cancelled service-card-status">Inactive</span>' : '') +
        '<h2 class="service-card-title">' + name + '</h2>' +
      '<div class="service-card-description-wrap"><p class="service-card-description is-collapsed">' + escapeHtml(service.description || 'Ask the clinic for more information about this treatment.') + '</p>' +
        '<button type="button" class="service-description-toggle hidden" aria-expanded="false">Read more</button></div>' +
        '<div class="service-card-bottom"><div class="service-card-price"><span>Price</span><strong>' + formatServicePrice(service.price || 0) + '</strong>' +
        (durationText ? '<span class="service-card-duration">' + escapeHtml(durationText) + '</span>' : '') +
        '</div>' + actions + '</div>' +
        '</div>' +
        '</article>';
    }).join('') + renderServicePagination(safePage, pageCount);
  };
  renderCards(el.patientServiceCards);
  renderCards(el.adminServiceCards, true);
  refreshServiceDescriptionToggles();
}

function renderServicePagination(page, pageCount) {
  if (pageCount <= 1) return '';
  const pages = new Set([1, pageCount, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pageCount));
  const ordered = [...pages].sort((a, b) => a - b);
  let previous = 0;
  const items = ordered.map((number) => {
    const gap = number - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
    previous = number;
    return gap + '<button type="button" class="pagination-page' + (number === page ? ' is-active' : '') + '" data-service-page="' + number + '" aria-label="Page ' + number + '"' + (number === page ? ' aria-current="page"' : '') + '>' + number + '</button>';
  }).join('');
  return '<nav class="pagination service-pagination" aria-label="Service pages"><button type="button" class="pagination-page" data-service-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>' + items + '<button type="button" class="pagination-page" data-service-page="' + Math.min(pageCount, page + 1) + '" aria-label="Next page"' + (page >= pageCount ? ' disabled' : '') + '>Next</button></nav>';
}

function refreshServiceDescriptionToggles() {
  document.querySelectorAll('.service-card-description-wrap').forEach((wrap) => {
    const description = wrap.querySelector('.service-card-description');
    const toggle = wrap.querySelector('.service-description-toggle');
    if (!description || !toggle) return;
    requestAnimationFrame(() => {
      const isExpanded = toggle.getAttribute('aria-expanded') === 'true';
      const isOverflowing = description.scrollHeight > description.clientHeight + 1;
      toggle.classList.toggle('hidden', !isOverflowing && !isExpanded);
    });
  });
}

window.addEventListener('resize', refreshServiceDescriptionToggles, { passive: true });

document.addEventListener('click', (event) => {
  const toggle = event.target.closest('.service-description-toggle');
  if (!toggle) return;
  const description = toggle.previousElementSibling;
  if (!description) return;
  const expanded = toggle.getAttribute('aria-expanded') !== 'true';
  description.classList.toggle('is-collapsed', !expanded);
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.textContent = expanded ? 'Show less' : 'Read more';
});

async function renderDentists() {
  const res = await api.get('dentists/list.php');
  if (!res.success) { showToast('Failed to load dentists.', 'error'); return; }
  const dentists = res.data || [];

  // Booking form select (patient book view)
  if (el.bookDentistField) {
    el.bookDentistField.innerHTML = '<option value="">' + (dentists.length ? '-- Choose a Dentist --' : 'No dentists are available') + '</option>' +
      dentists.map((dentist) => '<option value="' + Number(dentist.id) + '">' + escapeHtml(dentist.full_name) + (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') + '</option>').join('');
    el.bookDentistField.disabled = dentists.length === 0;
    updateBookingSummary();
  }

  // Patient home card: first listed dentist (or a neutral fallback)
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

  // Patient "Our Dentists" view: full list from the API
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
async function populateBookingDentist() { await renderDentists(); }

async function renderPatientAppointments() {
  const res = await api.get('appointments/mine.php');
  if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
  const appts = res.data || [];
  if (el.patientAppointmentsTbody) {
    if (appts.length === 0) {
      el.patientAppointmentsTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No appointments found.</td></tr>';
    } else {
      el.patientAppointmentsTbody.innerHTML = appts.map((a) => (
        '<tr>' +
        '<td>' + escapeHtml(a.appointment_date) + ' at ' + escapeHtml(a.time_slot) + '</td>' +
        '<td>' + escapeHtml(a.service_name || '') + '</td>' +
        '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
        '<td><span class="status-tag status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, '')) + '">' + escapeHtml(a.status || '') + '</span></td>' +
        '<td>' + (a.status === 'Pending' || a.status === 'Approved'
          ? '<button type="button" class="btn btn-sm btn-outline" onclick="rescheduleApt(' + Number(a.id) + ', \'' + escapeHtml(a.appointment_date) + '\')">Reschedule</button> ' +
            '<button type="button" class="btn btn-sm btn-outline" onclick="cancelApt(' + Number(a.id) + ')">Cancel</button>'
          : '-') + '</td>' +
        '</tr>'
      )).join('');
    }
  }
}

async function renderAdminAppointments() {
  const res = await api.get('appointments/all.php?page=' + adminApptPage + '&limit=50');
  if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
  const appts = res.data || [];
  const pagination = res.pagination || res.meta?.pagination || null;
  const selectedStatus = el.adminAppointmentFilter?.value || 'ALL';
  const visibleAppointments = selectedStatus === 'ALL'
    ? appts
    : appts.filter((appointment) => String(appointment.status || '').toLowerCase() === selectedStatus.toLowerCase());
  if (el.adminAppointmentsTbody) {
    if (visibleAppointments.length === 0) {
      const emptyMessage = appts.length ? 'No appointments match this status.' : 'No appointments found.';
      el.adminAppointmentsTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">' + emptyMessage + '</td></tr>';
    } else {
      const iconButton = (a, action, label, icon, variant) =>
        '<button type="button" class="icon-action-button ' + variant + '" data-id="' + Number(a.id) + '" data-action="' + action + '" aria-label="' + label + ' appointment" title="' + label + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + icon + '</svg></button>';
      const checkIcon = '<path d="m5 12 4 4L19 6"></path>';
      const cancelIcon = '<path d="m6 6 12 12M18 6 6 18"></path>';
      const trashIcon = '<path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path>';
      // A person with a diagonal slash: the patient did not arrive.
      const noShowIcon = '<circle cx="12" cy="8" r="4"></circle><path d="M4 21v-1a8 8 0 0 1 13.3-6"></path><path d="m16 19 5-5M21 19l-5-5"></path>';
      el.adminAppointmentsTbody.innerHTML = visibleAppointments.map((a) => {
        const statusClass = 'status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, ''));
        let actions;
        if (a.status === 'Pending') {
          actions = iconButton(a, 'approve', 'Approve', checkIcon, 'icon-action-success') +
                    iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
        } else if (a.status === 'Approved') {
          actions = iconButton(a, 'complete', 'Complete', checkIcon, 'icon-action-success') +
                    iconButton(a, 'no-show', 'Mark as no-show', noShowIcon, 'icon-action-neutral') +
                    iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
        } else if (a.status === 'Rescheduled') {
          actions = iconButton(a, 'approve', 'Approve', checkIcon, 'icon-action-success') +
                    iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
        } else {
          actions = '';
        }
        if (role === 'super-admin') actions += iconButton(a, 'archive', 'Delete', trashIcon, 'icon-action-danger');
        return (
          '<tr>' +
          '<td>' + escapeHtml(a.appointment_date) + ' (' + escapeHtml(a.time_slot) + ')</td>' +
          '<td>' + (role === 'super-admin' ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
          '<td>' + escapeHtml(a.service_name || '') + '</td>' +
          '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
          '<td><span class="status-tag ' + statusClass + '">' + escapeHtml(a.status || '') + '</span></td>' +
          '<td>' + actions + '</td>' +
          '</tr>'
        );
      }).join('');
    }
  }
  renderPaginationNav(document.getElementById('admin-appointments-pagination'), pagination, (page) => {
    adminApptPage = page;
    renderAdminAppointments();
  });
}

/** Local calendar date as YYYY-MM-DD (avoids UTC off-by-one vs the clinic day). */
function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

/**
 * Dashboard "Today" list: query the API for today's date range only.
 * Must not reuse the paginated appointments slice — those rows can sit on
 * any page and would silently empty the schedule.
 */
async function renderAdminTodayAppointments() {
  if (!el.adminTodayTbody) return;
  const today = localDateKey();
  const res = await api.get(
    'appointments/all.php?date_from=' + encodeURIComponent(today) +
    '&date_to=' + encodeURIComponent(today) +
    '&limit=200'
  );
  if (!res.success) {
    el.adminTodayTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">Failed to load today\'s appointments.</td></tr>';
    return;
  }
  const todayAppts = (res.data || []).slice().sort((a, b) =>
    String(a.time_slot || '').localeCompare(String(b.time_slot || ''))
  );
  if (todayAppts.length === 0) {
    el.adminTodayTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No appointments today.</td></tr>';
    return;
  }
  el.adminTodayTbody.innerHTML = todayAppts.map((a) => (
    '<tr>' +
    '<td>' + escapeHtml(a.time_slot) + '</td>' +
    '<td>' + (role === 'super-admin' ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
    '<td>' + escapeHtml(a.service_name || '') + '</td>' +
    '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
    '<td><span class="status-tag status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, '')) + '">' + escapeHtml(a.status || '') + '</span></td>' +
    '</tr>'
  )).join('');
}

/** Shared page-control painter for admin tables. */
function renderPaginationNav(nav, pagination, onPage) {
  if (!nav) return;
  if (!pagination || !pagination.total_pages || pagination.total_pages <= 1) {
    nav.innerHTML = '';
    return;
  }
  const page = Number(pagination.page) || 1;
  const pages = Number(pagination.total_pages) || 1;
  const total = Number(pagination.total) || 0;
  const numbers = [...new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  let previous = 0;
  const items = numbers.map((n) => {
    const gap = n - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
    previous = n;
    return gap + '<button type="button" class="pagination-page' + (n === page ? ' is-active' : '') + '" data-page="' + n + '"' + (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
  }).join('');
  nav.innerHTML =
    '<button type="button" class="pagination-page" data-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>‹</button>' +
    items +
    '<button type="button" class="pagination-page" data-page="' + Math.min(pages, page + 1) + '" aria-label="Next page"' + (page >= pages ? ' disabled' : '') + '>›</button>' +
    '<span class="pagination-count">' + total + ' records</span>';
  nav.onclick = (event) => {
    const btn = event.target.closest('[data-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.getAttribute('data-page'));
    if (next && next !== page) onPage(next);
  };
}

if (document.getElementById('booking-form')) {
  document.getElementById('booking-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const serviceId = document.getElementById('book-service').value;
    const dentistId = Number(document.getElementById('book-dentist').value);
    const date = document.getElementById('book-date').value;
    const time = document.getElementById('book-time').value;
    const notes = document.getElementById('book-notes').value;
    if (!serviceId || !dentistId || !date || !time) { showToast('Please choose a service, dentist, date, and time slot.', 'error'); return; }
    const svcText = document.getElementById('book-service').selectedOptions[0]?.text || 'service';
    const confirmed = await confirmModal({ title: 'Confirm Appointment', message: 'Book ' + escapeHtml(svcText) + ' on ' + date + ' at ' + time + '?' });
    if (!confirmed) return;
    const res = await api.post('appointments/book.php', {
      service_id: parseInt(serviceId),
      dentist_id: dentistId,
      appointment_date: date,
      time_slot: time,
      notes,
    });
    if (res.success) {
      showToast('Appointment booked successfully!');
      document.getElementById('booking-form').reset();
      refreshBookingSlots(); 
      await switchView('patient-appointments');
    } else { showToast(res.message || 'Booking failed.', 'error'); refreshBookingSlots(); }
  });
}

// Live slot availability for the booking form
const bookTimeSelect = document.getElementById('book-time');
const DEFAULT_SLOTS = bookTimeSelect ? Array.from(bookTimeSelect.options).map((o) => o.value).filter(Boolean) : [];
const SLOT_REASONS = { booked: 'Booked', passed: 'Unavailable', closed: 'Closed', off: 'Outside hours' };
let bookingSlotsRequestId = 0;

function updateBookingSummary() {
  const serviceSelect = document.getElementById('book-service');
  const dentistSelect = document.getElementById('book-dentist');
  const dateInput = document.getElementById('book-date');
  const timeSelect = document.getElementById('book-time');
  const service = serviceCatalog.find((item) => String(item.id) === serviceSelect?.value);
  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value || 'Select in the form';
  };
  setText('booking-summary-service', service?.service_name || 'Select in the form');
  const price = service ? Number(service.price) : NaN;
  setText('booking-summary-price', Number.isFinite(price) ? '₱' + price.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : 'Shown after service selection');
  const minutes = Number(service?.duration_minutes);
  setText('booking-summary-duration', Number.isFinite(minutes) && minutes > 0 ? minutes + ' minutes' : 'Shown after service selection');
  setText('booking-summary-dentist', dentistSelect?.selectedOptions[0]?.value ? dentistSelect.selectedOptions[0].text : 'Select in the form');
  setText('booking-summary-date', dateInput?.value || 'Select in the form');
  setText('booking-summary-time', timeSelect?.value || 'Select in the form');
}

['book-service', 'book-dentist', 'book-date', 'book-time'].forEach((id) => {
  document.getElementById(id)?.addEventListener('change', updateBookingSummary);
});
updateBookingSummary();

function renderTimeOptions(slots) {
  if (!bookTimeSelect) return;
  const previous = bookTimeSelect.value;
  bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('-- Choose Time --')) + '</option>' +
    slots.map((s) => '<option value="' + escapeHtml(s.time) + '"' + (s.available ? '' : ' disabled') + '>' +
      escapeHtml(s.available ? s.time : s.time + ' — ' + t(SLOT_REASONS[s.reason] || 'Unavailable')) + '</option>').join('');
  const keep = Array.from(bookTimeSelect.options).find((o) => o.value === previous && !o.disabled);
  bookTimeSelect.value = keep ? previous : '';
}

async function refreshBookingSlots() {
  const dateInput = document.getElementById('book-date');
  const dentistSelect = document.getElementById('book-dentist');
  const dateError = document.getElementById('book-date-error');
  if (!dateInput || !dentistSelect || !bookTimeSelect) return;
  if (dateError) dateError.textContent = '';
  const date = dateInput.value;
  const dentistValue = dentistSelect.value;
  const dentistId = Number(dentistValue);
  const requestId = ++bookingSlotsRequestId;
  if (!date || !dentistId) {
    bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Choose a date and dentist to see available times.')) + '</option>';
    bookTimeSelect.disabled = true;
    updateBookingSummary();
    return;
  }
  bookTimeSelect.disabled = true;
  bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Loading available times…')) + '</option>';
  try {
    const res = await api.get('appointments/slots.php?date=' + encodeURIComponent(date) + '&dentist_id=' + encodeURIComponent(dentistId));
    if (requestId !== bookingSlotsRequestId || dateInput.value !== date || dentistSelect.value !== dentistValue) return;
    if (!res.success || !res.data || !Array.isArray(res.data.slots)) {
      bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Could not load times. Please try another date or dentist.')) + '</option>';
      bookTimeSelect.disabled = true;
      updateBookingSummary();
      return;
    }
    renderTimeOptions(res.data.slots);
    const hasAvailableSlot = res.data.slots.some((slot) => slot.available);
    bookTimeSelect.disabled = !hasAvailableSlot;
    if (!hasAvailableSlot && bookTimeSelect.options[0]) {
      bookTimeSelect.options[0].textContent = t('No slots available. Choose another date or dentist.');
    }
    updateBookingSummary();
  } catch (error) {
    if (requestId !== bookingSlotsRequestId || dateInput.value !== date || dentistSelect.value !== dentistValue) return;
    bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Could not load times. Please try again or choose another date or dentist.')) + '</option>';
    bookTimeSelect.disabled = true;
    updateBookingSummary();
  }
}

(() => {
  const dateInput = document.getElementById('book-date');
  if (dateInput) {
    const n = new Date();
    dateInput.min = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
  }
  ['book-date', 'book-dentist'].forEach((id) => document.getElementById(id)?.addEventListener('change', refreshBookingSlots));
})();

window.cancelApt = async (id) => {
  const confirmed = await confirmModal({ title: 'Cancel Appointment', message: 'Are you sure you want to cancel this appointment?', danger: true });
  if (!confirmed) return;
  const cancelButton = document.querySelector('button[onclick="cancelApt(' + Number(id) + ')"]');
  if (cancelButton) cancelButton.disabled = true;
  const res = await api.patch('appointments/status.php', { id, status: 'Cancelled' });
  if (res.success) {
    showToast('Appointment cancelled.');
    await renderPatientAppointments();
    await renderAdminAppointments();
    await renderAdminTodayAppointments();
    await renderNotifications();
  } else { showToast(res.message || 'Failed to cancel.', 'error'); if (cancelButton) cancelButton.disabled = false; }
};

// Patient reschedule: pick a new date, then a free slot for the same dentist.
window.rescheduleApt = async (id, currentDate) => {
  const body = '' +
    '<div class="form-group"><label for="resched-date">New date</label>' +
    '<input type="date" id="resched-date" value="' + escapeHtml(currentDate || '') + '" required></div>' +
    '<div class="form-group"><label for="resched-slot">New time slot</label>' +
    '<select id="resched-slot" required disabled><option value="">Choose a date first</option></select>' +
    '<span class="field-hint" id="resched-hint"></span></div>';

  openModal('Reschedule Appointment', body, [
    { text: 'Cancel', value: false, class: 'btn-outline' },
    {
      text: 'Reschedule',
      class: 'btn-primary',
      value: async () => {
        const newDate = document.getElementById('resched-date')?.value || '';
        const newSlot = document.getElementById('resched-slot')?.value || '';
        if (!newDate || !newSlot) {
          showToast('Choose a new date and time slot.', 'error');
          return false;
        }
        const res = await api.patch('appointments/reschedule.php', { id, appointment_date: newDate, time_slot: newSlot });
        if (res.success) {
          showToast('Appointment rescheduled. Awaiting approval.');
          await renderPatientAppointments();
          await renderNotifications();
          return true;
        }
        showToast(res.message || 'Could not reschedule this appointment.', 'error');
        return false;
      },
    },
  ]);

  // Load free slots whenever the date changes inside the modal.
  const dateField = document.getElementById('resched-date');
  const slotField = document.getElementById('resched-slot');
  const hint = document.getElementById('resched-hint');
  if (!dateField || !slotField) return;
  let slotRequestId = 0;

  const loadSlots = async () => {
    const chosenDate = dateField.value;
    const requestId = ++slotRequestId;
    if (!chosenDate) {
      slotField.disabled = true;
      slotField.innerHTML = '<option value="">Choose a date first</option>';
      if (hint) hint.textContent = 'Select a new date to view available times.';
      return;
    }
    slotField.disabled = true;
    slotField.innerHTML = '<option value="">Loading…</option>';
    if (hint) hint.textContent = '';
    // Reuse the booking slots endpoint; it needs the dentist for this appointment.
    const appts = await api.get('appointments/mine.php');
    if (requestId !== slotRequestId || dateField.value !== chosenDate) return;
    const mine = (appts.data || []).find((a) => Number(a.id) === Number(id));
    const dentistId = mine?.dentist_id;
    if (!appts.success || !dentistId) {
      slotField.innerHTML = '<option value="">Could not load available times</option>';
      if (hint) hint.textContent = 'Please try again or contact the clinic for help.';
      return;
    }
    const res = await api.get('appointments/slots.php?date=' + encodeURIComponent(chosenDate) + '&dentist_id=' + encodeURIComponent(dentistId));
    if (requestId !== slotRequestId || dateField.value !== chosenDate) return;
    if (!res.success) {
      slotField.innerHTML = '<option value="">Could not load available times</option>';
      slotField.disabled = true;
      if (hint) hint.textContent = res.message || 'Please try again or choose another date.';
      return;
    }
    const slots = res.success ? (res.data?.slots || []) : [];
    const free = slots.filter((s) => typeof s === 'object' ? s.available : true);
    if (!free.length) {
      slotField.innerHTML = '<option value="">No free slots on this date</option>';
      slotField.disabled = true;
      if (hint) hint.textContent = 'Try another date — the clinic may be closed or fully booked.';
      return;
    }
    slotField.disabled = false;
    slotField.innerHTML = '<option value="">-- Choose a time --</option>' +
      free.map((s) => {
        const label = typeof s === 'object' ? s.time : s;
        return '<option value="' + escapeHtml(label) + '">' + escapeHtml(label) + '</option>';
      }).join('');
  };

  dateField.addEventListener('change', loadSlots);
  loadSlots();
};

window.deleteService = async (id) => {
  const confirmed = await confirmModal({
    title: 'Archive Service',
    message: 'Move this service to the archive? If it is already used by appointments it will be set to inactive instead, so past records stay intact.',
    danger: true,
  });
  if (!confirmed) return;
  const res = await api.del('services/manage.php', { id });
  if (res.success) { showToast(res.message || 'Service removed.'); await renderServices(); }
  else { showToast(res.message || 'Failed to archive service.', 'error'); }
};

async function openServiceForm(service = null) {
  const isEdit = Boolean(service);
  const resultPromise = openModal(isEdit ? 'Edit Service' : 'Add New Service',
    '<form id="form-service-editor">' +
    '<div class="form-group"><label for="m-service-name">Service Name</label><input id="m-service-name" type="text" maxlength="100" required></div>' +
    '<div class="form-group"><label for="m-service-description">Description</label><textarea id="m-service-description" rows="3" required></textarea></div>' +
    '<div class="form-group"><label for="m-service-price">Price (₱)</label><input id="m-service-price" type="number" min="0" step="0.01" required></div>' +
    '<div class="form-group"><label for="m-service-duration">Estimated duration (minutes)</label>' +
    '<input id="m-service-duration" type="number" min="15" max="480" step="15" value="60" required>' +
    '<span class="field-hint">Used to plan how long the appointment needs.</span></div>' +
    '<div class="form-group"><label for="m-service-active">Status</label>' +
    '<select id="m-service-active"><option value="1">Active — shown to patients</option>' +
    '<option value="0">Inactive — hidden from patients</option></select></div>' +
    '</form>', [
      { text: 'Cancel', class: 'btn-outline', value: false },
      { text: 'Confirm', class: 'btn-primary', value: () => ({
        service_name: document.getElementById('m-service-name').value.trim(),
        description: document.getElementById('m-service-description').value.trim(),
        price: document.getElementById('m-service-price').value,
        duration_minutes: document.getElementById('m-service-duration').value,
        is_active: Number(document.getElementById('m-service-active').value),
      }) },
    ]);
  document.getElementById('m-service-name').value = service?.service_name || '';
  document.getElementById('m-service-description').value = service?.description || '';
  document.getElementById('m-service-price').value = service?.price ?? '';
  document.getElementById('m-service-duration').value = service?.duration_minutes ?? 60;
  document.getElementById('m-service-active').value = String(service && Number(service.is_active) === 0 ? 0 : 1);
  const values = await resultPromise;
  if (!values) return;
  if (!values.service_name || !values.description || values.price === '' || !Number.isFinite(Number(values.price)) || Number(values.price) < 0) {
    showToast('Enter a service name, description, and valid non-negative price.', 'error');
    return;
  }
  const duration = Number(values.duration_minutes);
  if (!Number.isFinite(duration) || duration < 15 || duration > 480) {
    showToast('Duration must be between 15 and 480 minutes.', 'error');
    return;
  }
  const payload = {
    ...values,
    price: Number(values.price),
    duration_minutes: duration,
    is_active: Number(values.is_active) === 0 ? 0 : 1,
  };
  const response = isEdit
    ? await api.patch('services/manage.php', { id: Number(service.id), ...payload })
    : await api.post('services/manage.php', payload);
  if (!response.success) {
    showToast(response.message || (isEdit ? 'Could not update service.' : 'Could not add service.'), 'error');
    return;
  }
  showToast(isEdit ? 'Service updated successfully.' : 'Service added successfully.');
  // A name change or new service can move to another alphabetical page.
  // Return management to page one so the saved result is easy to find.
  if (el.adminServiceCards) servicePageByContainer.set(el.adminServiceCards, 1);
  await renderServices();
}

async function renderAdminRecords() {
  const res = await api.get('records/mine.php?page=' + adminRecordsPage + '&limit=50');
  if (!res.success) { showToast('Failed to load records.', 'error'); return; }
  const records = res.data || [];
  const pagination = res.pagination || res.meta?.pagination || null;
  if (el.adminRecordsTbody) {
    if (records.length === 0) { el.adminRecordsTbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No clinical records.</td></tr>'; }
    else { el.adminRecordsTbody.innerHTML = records.map((r) => (
      '<tr>' +
      '<td>' + escapeHtml(r.record_date || '') + '</td>' +
      '<td><strong>' + escapeHtml(r.patient_name || '') + '</strong></td>' +
      '<td class="record-time-cell">' + escapeHtml(formatRecordTime(r.record_time)) + '</td>' +
      '<td>' + escapeHtml(r.treatment_procedure || '') + '</td>' +
      '<td class="record-contact-cell">' + escapeHtml(r.patient_contact || '—') + '</td>' +
      '<td>' + escapeHtml(r.dentist_name || '') + '</td>' +
      '<td class="record-actions-cell">' +
        (r.status === 'Completed'
          ? '<span class="record-completed" role="status" aria-label="Completed" title="Completed"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"></path></svg></span>'
          : '<button type="button" class="icon-action-button icon-action-success" data-record-action="complete" data-record-id="' + Number(r.id) + '" aria-label="Mark record complete" title="Mark complete"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"></path></svg></button>') +
        '<button type="button" class="icon-action-button icon-action-danger" data-record-action="archive" data-record-id="' + Number(r.id) + '" aria-label="Archive dental record" title="Move to archive"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path></svg></button>' +
      '</td>' +
      '</tr>'
    )).join(''); }
  }
  renderPaginationNav(document.getElementById('admin-records-pagination'), pagination, (page) => {
    adminRecordsPage = page;
    renderAdminRecords();
  });
}

function formatRecordTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return '—';
  const hour = Number(match[1]);
  if (hour < 0 || hour > 23) return '—';
  return (hour % 12 || 12) + ':' + match[2] + ' ' + (hour < 12 ? 'AM' : 'PM');
}

if (document.getElementById('btn-modal-record')) {
  document.getElementById('btn-modal-record').addEventListener('click', async () => {
    const [servicesRes, dentistsRes] = await Promise.all([
      api.get('services/list.php'),
      api.get('dentists/list.php'),
    ]);
    if (!servicesRes.success || !dentistsRes.success) {
      showToast('Could not load services or doctors for the clinical record form.', 'error');
      return;
    }
    const services = servicesRes.data || [];
    const allDentists = dentistsRes.data || [];
    const dentists = role === 'doctor' && dentistInfo
      ? allDentists.filter((dentist) => Number(dentist.id) === Number(dentistInfo.id))
      : allDentists;
    if (!services.length || !dentists.length) {
      showToast(!services.length ? 'Add a service before creating a clinical record.' : 'Add an attending doctor before creating a clinical record.', 'error');
      return;
    }
    const serviceOptions = services.map((service) => '<option value="' + Number(service.id) + '">' + escapeHtml(service.service_name) + '</option>').join('');
    const dentistOptions = dentists.map((dentist) => '<option value="' + Number(dentist.id) + '"' + (role === 'doctor' && Number(dentist.id) === Number(dentistInfo?.id) ? ' selected' : '') + '>' + escapeHtml(dentist.full_name) + (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') + '</option>').join('');
    const now = new Date();
    const localToday = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const modalResult = openModal('Add Clinical Record',
      '<form id="form-add-record">' +
      '<div class="form-group"><label for="m-rec-patient-name">Patient Name <span class="required-mark">*</span></label><input type="text" id="m-rec-patient-name" maxlength="255" autocomplete="name" required placeholder="Enter patient name"></div>' +
      '<div class="form-group"><label for="m-rec-contact">Contact Number <span class="required-mark">*</span></label><input type="tel" id="m-rec-contact" maxlength="40" autocomplete="tel" required placeholder="Patient contact number"></div>' +
      '<div class="form-group"><label for="m-rec-service">Service <span class="required-mark">*</span></label><select id="m-rec-service" required><option value="">-- Choose a Service --</option>' + serviceOptions + '</select></div>' +
      '<div class="form-group"><label for="m-rec-dentist">Attending Doctor <span class="required-mark">*</span></label><select id="m-rec-dentist" required' + (role === 'doctor' ? ' disabled' : '') + '><option value="">-- Choose a Doctor --</option>' + dentistOptions + '</select></div>' +
      '<div class="grid-2col"><div class="form-group"><label for="m-rec-date">Date <span class="required-mark">*</span></label><input type="date" id="m-rec-date" value="' + localToday + '" required></div>' +
      '<div class="form-group"><label for="m-rec-time">Time <span class="required-mark">*</span></label><input type="time" id="m-rec-time" required></div></div>' +
      '</form>',
      [ { text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Save Record', class: 'btn-primary', value: true } ]);
    const recordForm = document.getElementById('form-add-record');
    const saveRecordButton = document.querySelector('#modal-footer .btn-primary');
    saveRecordButton?.addEventListener('click', (event) => {
      if (!recordForm.reportValidity()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    const confirmed = await modalResult;
    if (!confirmed) return;
    const patientName = document.getElementById('m-rec-patient-name').value.trim();
    const contact = document.getElementById('m-rec-contact').value.trim();
    const serviceId = document.getElementById('m-rec-service').value;
    const dentistId = document.getElementById('m-rec-dentist').value || dentistInfo?.id;
    const date = document.getElementById('m-rec-date').value;
    const time = document.getElementById('m-rec-time').value;
    if (!patientName || !contact || !serviceId || !dentistId || !date || !time) { showToast('Please complete the patient name, contact number, service, doctor, date, and time fields.', 'error'); return; }
    const res = await api.post('records/add.php', {
      patient_name: patientName,
      dentist_id: parseInt(dentistId),
      service_id: parseInt(serviceId),
      patient_contact: contact,
      record_date: date,
      record_time: time,
    });
    if (res.success) { showToast('Clinical record added.'); closeModal(); await renderAdminRecords(); await renderPatientRecords(); }
    else { showToast(res.message || 'Failed to add record.', 'error'); }
  });
}

async function renderNotifications() {
  if (notificationsRequestInFlight) return;
  notificationsRequestInFlight = true;
  try {
    const res = await api.get('notifications/list.php', { headers: { 'X-Background-Poll': '1' } });
    if (!res.success) return;
    const notifications = Array.isArray(res.data.notifications) ? res.data.notifications : [];
    const unreadCount = Number(res.data.unread_count) || 0;
    const notifToggle = document.getElementById('btn-notif-toggle');
    if (el.notifCountBadge) {
      el.notifCountBadge.textContent = unreadCount;
      el.notifCountBadge.classList.toggle('hidden', unreadCount === 0);
    }
    if (notifToggle) notifToggle.setAttribute('aria-label', unreadCount ? 'Notifications, ' + unreadCount + ' unread' : 'Notifications');
    const markAllReadButton = document.getElementById('btn-mark-all-read');
    if (markAllReadButton) markAllReadButton.disabled = unreadCount === 0;

    if (knownNotificationIds === null) {
      knownNotificationIds = new Set(notifications.map((item) => String(item.id)));
    } else {
      const arriving = notifications.filter((item) => Number(item.is_read) === 0 && !knownNotificationIds.has(String(item.id)));
      if (arriving.length > 3) showToast('You have ' + arriving.length + ' new notifications.', 'info');
      else arriving.slice().reverse().forEach((item) => showToast('New notification: ' + item.message, 'info'));
      notifications.forEach((item) => knownNotificationIds.add(String(item.id)));
    }

    const notificationSnapshot = JSON.stringify(notifications.map((item) => [item.id, item.message, item.is_read, item.created_at]));
    if (el.notifListContainer && notificationSnapshot !== lastNotificationSnapshot) {
      const previousScrollTop = el.notifListContainer.scrollTop;
      if (notifications.length === 0) { el.notifListContainer.innerHTML = '<li class="empty-list-text">No new notifications.</li>'; }
      else { el.notifListContainer.innerHTML = notifications.map((n) => {
        const isUnread = Number(n.is_read) === 0;
        return '<li class="notification-item notif-item' + (isUnread ? ' is-unread' : '') + '">' +
          '<button type="button" class="notification-item-button" data-notification-id="' + Number(n.id) + '" aria-label="Open notification: ' + escapeHtml(n.message) + '">' +
          '<div class="notification-message-row"><div class="notification-message">' + escapeHtml(n.message) + '</div>' +
          (isUnread ? '<span class="notification-unread-indicator"><span class="notification-unread-dot" aria-hidden="true"></span><span class="sr-only">Unread notification</span></span>' : '') + '</div>' +
          '<span class="notification-date">' + escapeHtml(n.created_at || '') + '</span>' +
          '</button>' +
          '</li>';
      }).join(''); }
      el.notifListContainer.scrollTop = previousScrollTop;
      lastNotificationSnapshot = notificationSnapshot;
    }
  } finally {
    notificationsRequestInFlight = false;
  }
}

function startNotificationPolling() {
  const refreshWhenVisible = () => {
    if (document.visibilityState === 'visible') renderNotifications();
  };
  window.setInterval(refreshWhenVisible, 30000);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('focus', refreshWhenVisible);
}

function isSearchDestinationAvailable(target) {
  if (!document.getElementById('view-' + target)) return false;
  const navLink = document.querySelector('.nav-link[data-view="' + target + '"]');
  if (navLink && navLink.closest('li') && getComputedStyle(navLink.closest('li')).display !== 'none') return true;

  const prefix = role === 'patient' ? 'patient-' : 'admin-';
  return Array.from(document.querySelectorAll('.profile-dropdown-item[data-view-target]'))
    .some((item) => prefix + item.getAttribute('data-view-target') === target);
}

async function renderGlobalSearch(query) {
  const panel = document.getElementById('global-search-results');
  if (!panel) return;
  const term = query.trim();
  if (term.length < 2) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    document.getElementById('global-search-input')?.setAttribute('aria-expanded', 'false');
    return;
  }

  panel.innerHTML = '<div class="global-search-message">Searching…</div>';
  panel.classList.remove('hidden');
  document.getElementById('global-search-input')?.setAttribute('aria-expanded', 'true');
  const params = new URLSearchParams({ q: term });
  const res = await api.get('search/global.php?' + params.toString());
  if (document.getElementById('global-search-input')?.value.trim() !== term) return;
  if (!res.success) {
    panel.innerHTML = '<div class="global-search-message">' + escapeHtml(res.message || 'Search failed.') + '</div>';
    return;
  }

  const data = res.data || {};
  const isAdmin = role === 'super-admin' || role === 'doctor';
  const groups = [
    { title: 'Appointments', target: isAdmin ? 'admin-appointments' : 'patient-appointments', items: (data.appointments || []).map((item) => ({ label: [item.appointment_date, item.time_slot].filter(Boolean).join(' '), detail: [item.patient_name, item.service_name, item.status].filter(Boolean).join(' · ') })) },
    { title: 'Services', target: isAdmin ? 'admin-services' : 'patient-services', items: (data.services || []).map((item) => ({ label: item.service_name, detail: item.description || '' })) },
    { title: 'Patients', target: isAdmin ? 'admin-patients' : 'patient-profile', items: (data.patients || []).map((item) => ({ label: item.full_name, detail: item.email || '' })) },
    { title: 'Dentists', target: isAdmin ? 'admin-dentists' : 'patient-dentists', items: (data.dentists || []).map((item) => ({ label: item.full_name, detail: item.specialization || '' })) },
  ].filter((group) => group.items.length && isSearchDestinationAvailable(group.target));

  if (!groups.length) {
    panel.innerHTML = '<div class="global-search-message">No matches found.</div>';
    return;
  }
  panel.innerHTML = groups.map((group) => '<section class="global-search-group"><h3>' + escapeHtml(group.title) + '</h3>' +
    group.items.map((item) => '<button type="button" class="global-search-result" data-search-view="' + group.target + '"><strong>' + escapeHtml(item.label || '') + '</strong>' +
      (item.detail ? '<span>' + escapeHtml(item.detail) + '</span>' : '') + '</button>').join('') + '</section>').join('');
}

async function renderDashboardIfRoleAdminOrDoctor() {
  if (role !== 'super-admin' && role !== 'doctor') return;
  const res = await api.get('dashboard/stats.php');
  if (!res.success) return;
  const k = res.data;
  if (el.kpiTotalPatients) el.kpiTotalPatients.textContent = k.total_patients ?? 0;
  if (el.kpiTodayAppointments) el.kpiTodayAppointments.textContent = k.today_appointments ?? 0;
  if (el.kpiActiveDentists) el.kpiActiveDentists.textContent = k.active_dentists ?? 0;
  if (el.kpiPendingRequests) el.kpiPendingRequests.textContent = k.pending_requests ?? 0;
  const dentistSub = document.getElementById('kpi-active-dentists-sub');
  if (dentistSub) {
    const count = Number(k.active_dentists) || 0;
    dentistSub.textContent = count === 1 ? '1 dentist on staff' : count + ' dentists on staff';
  }
}

async function renderAdminPatients() {
  const res = await api.get('users/list.php?role=patient');
  if (!res.success) { showToast('Failed to load patients.', 'error'); return; }
  const patients = res.data || [];
  if (el.adminPatientsTbody) {
    const q = el.adminPatientsSearch ? el.adminPatientsSearch.value.toLowerCase() : '';
    const filtered = patients.filter((p) => p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
    if (filtered.length === 0) { el.adminPatientsTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No patients found.</td></tr>'; }
    else { el.adminPatientsTbody.innerHTML = filtered.map((p) => (
      '<tr>' +
      '<td>' + p.id + '</td>' +
      '<td><button type="button" class="text-link-button" data-patient-profile="' + Number(p.id) + '">' + escapeHtml(p.full_name) + '</button></td>' +
      '<td>' + escapeHtml(p.email) + '</td>' +
      '<td>' + escapeHtml(p.phone_number || '') + '</td>' +
      '<td>' + escapeHtml(p.created_at || '') + '</td>' +
      '</tr>'
    )).join(''); }
  }
}
if (document.getElementById('admin-patient-search')) {
  document.getElementById('admin-patient-search').addEventListener('input', renderAdminPatients);
}
async function showPatientProfileModal(patientId) {
  const response = await api.get('users/patient-profile.php?id=' + encodeURIComponent(patientId));
  if (!response.success) { showToast(response.message || 'Could not load patient profile.', 'error'); return; }
  const profile = response.data || {};
  const display = (value) => value === null || value === undefined || String(value).trim() === '' ? 'Not provided' : String(value);
  const fields = [
    ['Patient ID', profile.id], ['Full name', profile.full_name], ['Email', profile.email], ['Phone', profile.phone_number],
    ['Emergency contact', profile.emergency_contact], ['Address', profile.home_address],
    ['Date of birth', profile.date_of_birth], ['Registered', profile.created_at],
  ];
  const next = profile.next_appointment;
  const latest = profile.latest_record;
  const summary = [
    ['Completed appointments', Number(profile.completed_appointments) || 0],
    ['Next appointment', next ? [next.appointment_date, next.time_slot, next.service_name, next.status].filter(Boolean).join(' · ') : 'No upcoming appointment'],
    ['Most recent treatment', latest ? [latest.record_date, latest.treatment_procedure].filter(Boolean).join(' · ') : 'No dental record yet'],
  ];
  const list = (items) => '<dl class="patient-profile-modal-list">' + items.map(([label, value]) =>
    '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(display(value)) + '</dd></div>'
  ).join('') + '</dl>';
  const body = '<div class="patient-profile-modal-layout"><section class="patient-profile-modal-section"><h3>Profile details</h3>' + list(fields) + '</section>' +
    '<section class="patient-profile-modal-section"><h3>Visit summary</h3>' + list(summary) + '</section></div>';
  openModal('Patient Profile', body, [{ text: 'Close', class: 'btn-primary', value: true }]);
}
const profileTables = [el.adminPatientsTbody, el.adminAppointmentsTbody, el.adminTodayTbody].filter(Boolean);
profileTables.forEach((table) => table.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-patient-profile]');
  if (!trigger) return;
  showPatientProfileModal(trigger.dataset.patientProfile);
}));
async function renderAdminServices() { await renderServices(); }

// ---------- Dentist availability -----------------------------------------
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
// Dentist availability state for the page currently open.
let availabilityState = { dentistId: null, days: [], daysOff: [], clinicHours: { start_minute: 480, end_minute: 1020 } };

/** minutes from midnight -> "HH:MM" for <input type="time"> */
function minutesToTime(minutes) {
  const m = Math.max(0, Math.min(1439, Number(minutes) || 0));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/** "HH:MM" from <input type="time"> -> minutes from midnight */
function timeToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function renderAvailabilityDays() {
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

function renderDaysOff() {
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
function collectAvailabilityFromForm() {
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
function applyAvailabilityData(data) {
  availabilityState.dentistId = data.dentist_id || availabilityState.dentistId;
  availabilityState.days = data.availability || [];
  availabilityState.daysOff = data.days_off || [];
  availabilityState.clinicHours = data.clinic_hours || { start_minute: 480, end_minute: 1020 };

  const hint = document.getElementById('avail-dentist-hint');
  if (hint) {
    hint.textContent = availabilityState.days.length
      ? 'Clinic hours are ' + minutesToTime(availabilityState.clinicHours.start_minute) +
        ' to ' + minutesToTime(availabilityState.clinicHours.end_minute) + '.'
      : 'No hours configured yet, so this dentist follows the clinic schedule.';
  }
  renderAvailabilityDays();
  renderDaysOff();
}

async function loadDentistAvailability(dentistId) {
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

async function renderAdminDentists() {
  const select = document.getElementById('avail-dentist-select');
  if (!select) return;

  // A dentist has exactly one calendar: their own. Hide the picker entirely.
  if (role === 'doctor') {
    const pickerCard = select.closest('.card');
    if (pickerCard) pickerCard.classList.add('hidden');
    const res = await api.get('dentists/availability.php');
    if (!res.success) {
      showToast(res.message || 'Could not load your availability.', 'error');
      return;
    }
    applyAvailabilityData(res.data);
    return;
  }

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

// ---------- Administrator IP allowlist -----------------------------------
// Only a super-admin sees this card; the endpoint enforces that too.
async function renderAdminIpList() {
  const list = document.getElementById('admin-ip-list');
  const status = document.getElementById('admin-ip-status');
  if (!list || !status) return;

  const res = await api.get('settings/admin-ip.php');
  if (!res.success) {
    status.textContent = res.message || 'Could not load the allowlist.';
    list.innerHTML = '';
    return;
  }

  const { entries, current_ip: currentIp, enforced, current_allowed: currentAllowed } = res.data;

  if (!enforced) {
    status.textContent = `No addresses are restricted, so administrators can sign in from anywhere. Your current address is ${currentIp}.`;
  } else if (currentAllowed) {
    status.textContent = `Administrator sign-in is restricted to the addresses below. Your current address ${currentIp} is allowed.`;
  } else {
    status.textContent = `Warning: your current address ${currentIp} is not on the list, so you cannot sign in as an administrator from here.`;
  }

  if (!entries.length) {
    list.innerHTML = '<p class="text-sub">No addresses added yet.</p>';
    return;
  }

  list.innerHTML = entries.map((entry) => `
    <div class="admin-ip-row">
      <div>
        <strong>${escapeHtml(entry.ip_address)}</strong>
        ${entry.label ? `<span class="text-sub"> - ${escapeHtml(entry.label)}</span>` : ''}
        ${Number(entry.is_active) === 1 ? '' : '<span class="badge badge-inactive">Disabled</span>'}
      </div>
      <div class="admin-ip-actions">
        <button type="button" class="btn btn-small btn-secondary"
                data-ip-toggle="${Number(entry.id) || 0}" data-ip-active="${Number(entry.is_active) === 1 ? 1 : 0}">
          ${Number(entry.is_active) === 1 ? 'Disable' : 'Enable'}
        </button>
        <button type="button" class="btn btn-small btn-danger" data-ip-remove="${Number(entry.id) || 0}">Remove</button>
      </div>
    </div>
  `).join('');
}

async function submitAdminIp(address, label) {
  const res = await api.post('settings/admin-ip.php', { ip_address: address, label: label || '' });
  if (res.success) {
    showToast('Address added to the allowlist.', 'success');
    await renderAdminIpList();
  } else {
    showToast(res.message || 'Could not add that address.', 'error');
  }
}
// The dentists page is rendered by the availability manager above, which
// loads the dentist list and then that dentist's working hours.

function setProfileError(message) {
  const nameError = document.getElementById('profile-name-error');
  const phoneError = document.getElementById('profile-phone-error');
  if (nameError) nameError.textContent = message?.field === 'name' ? message.text : '';
  if (phoneError) phoneError.textContent = message?.field === 'phone' ? message.text : '';
  document.getElementById('profile-fullname')?.setAttribute('aria-invalid', String(message?.field === 'name'));
  document.getElementById('profile-phone')?.setAttribute('aria-invalid', String(message?.field === 'phone'));
}

function profileFormIsDirty() {
  if (!patientProfileBaseline || !el.patientProfileForm) return false;
  return document.getElementById('profile-fullname')?.value.trim() !== patientProfileBaseline.full_name
    || document.getElementById('profile-phone')?.value.trim() !== (patientProfileBaseline.phone_number || '')
    || (document.getElementById('profile-emergency')?.value || '').trim() !== (patientProfileBaseline.emergency_contact || '')
    || (document.getElementById('profile-address')?.value || '').trim() !== (patientProfileBaseline.home_address || '')
    || (document.getElementById('profile-dob')?.value || '').trim() !== (patientProfileBaseline.date_of_birth || '');
}

function resetProfileEdit() {
  if (!patientProfileData || !el.patientProfileForm) return;
  document.getElementById('profile-fullname').value = patientProfileData.full_name || '';
  document.getElementById('profile-phone').value = patientProfileData.phone_number || '';
  const emergencyField = document.getElementById('profile-emergency');
  if (emergencyField) emergencyField.value = patientProfileData.emergency_contact || '';
  const addressField = document.getElementById('profile-address');
  if (addressField) addressField.value = patientProfileData.home_address || '';
  const dobField = document.getElementById('profile-dob');
  if (dobField) dobField.value = patientProfileData.date_of_birth || '';
  setProfileError(null);
  el.patientProfileForm.classList.add('hidden');
  document.getElementById('patient-profile-readonly')?.classList.remove('hidden');
  document.getElementById('profile-edit-button').classList.remove('hidden');
  document.getElementById('profile-readonly-hint').textContent = 'View only';
  patientProfileBaseline = {
    full_name: patientProfileData.full_name || '',
    phone_number: patientProfileData.phone_number || '',
    emergency_contact: patientProfileData.emergency_contact || '',
    home_address: patientProfileData.home_address || '',
    date_of_birth: patientProfileData.date_of_birth || '',
  };
}

function formatPatientDate(value) {
  if (!value) return 'Not available';
  const date = new Date(String(value).slice(0, 10) + 'T00:00:00');
  return Number.isNaN(date.getTime()) ? 'Not available' : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

function displayPatientProfile(profile) {
  patientProfileData = profile;
  const name = profile.full_name || 'Patient';
  document.getElementById('patient-profile-name').textContent = name;
  document.getElementById('patient-profile-avatar').textContent = name.split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase();
  document.getElementById('patient-profile-id').textContent = '#' + String(profile.id);
  document.getElementById('profile-display-name').textContent = name;
  document.getElementById('profile-display-email').textContent = profile.email || 'Not provided';
  document.getElementById('profile-display-phone').textContent = profile.phone_number || 'Not provided';
  document.getElementById('profile-display-emergency-name').textContent = profile.emergency_contact || 'Not provided';
  document.getElementById('profile-display-emergency-phone').textContent = profile.emergency_contact ? 'See above' : 'Not provided';
  document.getElementById('profile-display-address').textContent = profile.home_address || 'Not provided';
  const dobDisplay = document.getElementById('profile-display-dob');
  if (dobDisplay) {
    if (profile.date_of_birth) {
      const born = new Date(profile.date_of_birth + 'T00:00:00');
      const age = Math.floor((Date.now() - born.getTime()) / 31557600000);
      dobDisplay.textContent = formatPatientDate(profile.date_of_birth) + (Number.isFinite(age) && age >= 0 ? ' · ' + age + ' years old' : '');
    } else {
      dobDisplay.textContent = 'Not provided';
    }
  }
  document.getElementById('profile-display-created').textContent = formatPatientDate(profile.created_at);
  document.getElementById('profile-completed-count').textContent = String(Number(profile.completed_appointments) || 0);
  const next = profile.next_appointment;
  document.getElementById('profile-next-appointment').textContent = next
    ? formatPatientDate(next.appointment_date) + ' · ' + (next.time_slot || '')
    : 'No upcoming appointment';
  document.getElementById('profile-next-service').textContent = next ? (next.service_name + ' · ' + next.status) : '';
  document.getElementById('profile-fullname').value = name;
  document.getElementById('profile-email').value = profile.email || '';
  document.getElementById('profile-phone').value = profile.phone_number || '';
  const emergencyInput = document.getElementById('profile-emergency');
  if (emergencyInput) emergencyInput.value = profile.emergency_contact || '';
  const addressInput = document.getElementById('profile-address');
  if (addressInput) addressInput.value = profile.home_address || '';
  const dobInput = document.getElementById('profile-dob');
  if (dobInput) dobInput.value = profile.date_of_birth || '';
  document.getElementById('settings-account-email').value = profile.email || '';
  currentUser.full_name = name;
  currentUser.email = profile.email || currentUser.email;
  document.querySelector('#profile-dropdown-panel .profile-dropdown-identity strong')?.replaceChildren(document.createTextNode(name));
  const menuName = document.querySelector('#btn-profile-toggle .profile-menu-name');
  if (menuName) menuName.textContent = name;
  resetProfileEdit();
}

async function renderPatientProfile() {
  const state = document.getElementById('patient-profile-state');
  const content = document.getElementById('patient-profile-content');
  const error = document.getElementById('patient-profile-error');
  state?.classList.remove('hidden');
  if (state) state.textContent = 'Loading your profile…';
  content?.classList.add('hidden');
  error?.classList.add('hidden');
  const res = await api.get('auth/profile.php');
  if (!res.success || !res.data) {
    state?.classList.add('hidden');
    error?.classList.remove('hidden');
    return;
  }
  displayPatientProfile(res.data);
  state?.classList.add('hidden');
  content?.classList.remove('hidden');
  renderProfileHistory();
  const edit = document.getElementById('profile-edit-button');
  if (edit) edit.disabled = false;
}

async function renderProfileHistory() {
  const tbody = document.getElementById('profile-history-tbody');
  if (!tbody) return;
  const res = await api.get('appointments/mine.php');
  if (!res.success) { tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Failed to load appointments.</td></tr>'; return; }
  const rows = (res.data || []).slice(0, 5);
  tbody.innerHTML = rows.length ? rows.map((a) => {
    const status = a.status || 'Pending';
    return '<tr><td>' + escapeHtml(formatPatientDate(a.appointment_date)) + '</td>' +
      '<td>' + escapeHtml(a.service_name || '') + '</td>' +
      '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
      '<td><span class="status-tag status-' + escapeHtml(status.toLowerCase()) + '">' + escapeHtml(status) + '</span></td></tr>';
  }).join('') : '<tr><td colspan="4" class="empty-cell">No appointments found.</td></tr>';
}

async function renderPatientSettings() {
  const state = document.getElementById('patient-settings-state');
  const content = document.getElementById('patient-settings-content');
  const error = document.getElementById('patient-settings-error');
  state?.classList.remove('hidden');
  if (state) state.textContent = 'Loading your settings…';
  content?.classList.add('hidden');
  error?.classList.add('hidden');
  const [profileRes, preferenceRes, languageRes] = await Promise.all([
    api.get('auth/profile.php'),
    api.get('preferences/notifications.php'),
    api.get('preferences/language.php'),
  ]);
  if (!profileRes.success || !preferenceRes.success) {
    state?.classList.add('hidden');
    error?.classList.remove('hidden');
    return;
  }
  document.getElementById('settings-account-email').value = profileRes.data.email || '';
  const toggle = document.getElementById('patient-inapp-notifications');
  if (toggle) toggle.checked = Boolean(preferenceRes.data.in_app_enabled);
  const languageSelect = document.getElementById('patient-language-select');
  if (languageSelect) languageSelect.value = languageRes.success ? languageRes.data.language_preference : 'en';
  state?.classList.add('hidden');
  content?.classList.remove('hidden');
}

if (document.getElementById('profile-edit-button')) {
  document.getElementById('profile-edit-button').addEventListener('click', () => {
    patientProfileBaseline = { full_name: patientProfileData?.full_name || '', phone_number: patientProfileData?.phone_number || '' };
    document.getElementById('patient-profile-readonly')?.classList.add('hidden');
    el.patientProfileForm?.classList.remove('hidden');
    document.getElementById('profile-edit-button').classList.add('hidden');
    document.getElementById('profile-readonly-hint').textContent = 'Editing';
    document.getElementById('profile-fullname')?.focus();
  });
}

if (el.patientProfileForm) {
  el.patientProfileForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!el.patientProfileForm.reportValidity()) return;
    const fullName = document.getElementById('profile-fullname').value.trim();
    const phone = document.getElementById('profile-phone').value.trim();
    const emergencyContact = (document.getElementById('profile-emergency')?.value || '').trim();
    const homeAddress = (document.getElementById('profile-address')?.value || '').trim();
    const dateOfBirth = (document.getElementById('profile-dob')?.value || '').trim();
    setProfileError(null);
    if (fullName.length < 2 || fullName.length > 100) { setProfileError({ field: 'name', text: 'Enter a name between 2 and 100 characters.' }); document.getElementById('profile-fullname').focus(); return; }
    if (phone && !/^\+?[0-9 ()\-\.]{7,20}$/.test(phone)) { setProfileError({ field: 'phone', text: 'Enter a valid phone number.' }); document.getElementById('profile-phone').focus(); return; }
    if (emergencyContact.length > 150) { showToast('The emergency contact must be 150 characters or fewer.', 'error'); return; }
    if (homeAddress.length > 255) { showToast('The address must be 255 characters or fewer.', 'error'); return; }
    if (dateOfBirth) {
      const parsed = new Date(dateOfBirth + 'T00:00:00');
      if (Number.isNaN(parsed.getTime()) || parsed > new Date()) {
        showToast('Enter a date of birth that is not in the future.', 'error');
        return;
      }
    }
    const confirmed = await confirmModal({ title: 'Save Profile Changes', message: 'Save these changes to your profile?' });
    if (!confirmed) return;
    const save = document.getElementById('profile-save-button');
    save.disabled = true;
    const res = await api.patch('auth/profile.php', {
      full_name: fullName,
      phone_number: phone,
      emergency_contact: emergencyContact,
      home_address: homeAddress,
      date_of_birth: dateOfBirth,
    });
    save.disabled = false;
    if (!res.success) { showToast(res.message || 'Profile update failed.', 'error'); return; }
    patientProfileData.full_name = res.data.full_name;
    patientProfileData.phone_number = res.data.phone_number;
    patientProfileData.emergency_contact = res.data.emergency_contact;
    patientProfileData.home_address = res.data.home_address;
    patientProfileData.date_of_birth = res.data.date_of_birth;
    displayPatientProfile(patientProfileData);
    showToast('Profile updated successfully.');
  });
  document.getElementById('profile-cancel-button')?.addEventListener('click', async () => {
    if (profileFormIsDirty()) {
      const discard = await confirmModal({ title: 'Discard Profile Changes?', message: 'Discard your unsaved profile changes?', danger: true });
      if (!discard) return;
    }
    resetProfileEdit();
  });
}

if (document.getElementById('profile-retry-button')) document.getElementById('profile-retry-button').addEventListener('click', renderPatientProfile);
if (document.getElementById('settings-retry-button')) document.getElementById('settings-retry-button').addEventListener('click', renderPatientSettings);

if (document.getElementById('language-preference-form')) {
  document.getElementById('language-preference-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const select = document.getElementById('patient-language-select');
    const saveButton = document.getElementById('language-preference-submit');
    const status = document.getElementById('language-preference-status');
    const language = select?.value;
    if (!['en', 'fil'].includes(language)) {
      if (status) status.textContent = 'Choose a valid language.';
      return;
    }
    if (saveButton) saveButton.disabled = true;
    if (status) status.textContent = 'Saving…';
    const result = await api.patch('preferences/language.php', { language_preference: language });
    if (saveButton) saveButton.disabled = false;
    if (!result.success) {
      if (status) status.textContent = 'Could not save your language preference. Please try again.';
      showToast(result.message || 'Could not save your language preference. Please try again.', 'error');
      return;
    }
    setLanguage(result.data.language_preference);
    if (status) status.textContent = 'Language preference saved.';
    showToast('Language preference saved.');
  });
}

if (document.getElementById('patient-inapp-notifications')) {
  document.getElementById('patient-inapp-notifications').addEventListener('change', async (event) => {
    const toggle = event.currentTarget;
    const requested = toggle.checked;
    toggle.disabled = true;
    const status = document.getElementById('notification-preference-status');
    if (status) status.textContent = 'Saving…';
    const result = await api.patch('preferences/notifications.php', { in_app_enabled: requested });
    toggle.disabled = false;
    if (!result.success) {
      toggle.checked = !requested;
      if (status) status.textContent = 'Could not save this preference. Your previous setting is still active.';
      showToast(result.message || 'Could not save notification settings.', 'error');
      return;
    }
    if (status) status.textContent = 'Preference saved.';
    showToast('Notification preference saved.');
  });
}

if (document.getElementById('change-password-form')) {
  const passwordForm = document.getElementById('change-password-form');
  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!passwordForm.reportValidity()) return;
    const currentPassword = document.getElementById('curr-password').value;
    const newPassword = document.getElementById('new-password').value;
    const confirmPassword = document.getElementById('confirm-new-password').value;
    if (newPassword.length < 12 || newPassword.length > 72) { showToast('New password must be between 12 and 72 characters.', 'error'); return; }
    if (newPassword !== confirmPassword) { showToast('The new passwords do not match.', 'error'); document.getElementById('confirm-new-password').focus(); return; }
    if (newPassword === currentPassword) { showToast('Choose a new password different from your current password.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Change Password', message: 'Change your account password?' });
    if (!confirmed) return;
    const submit = document.getElementById('settings-password-submit');
    submit.disabled = true;
    const res = await api.post('auth/password.php', { current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
    submit.disabled = false;
    if (res.success) { showToast('Password changed successfully.'); passwordForm.reset(); }
    else showToast(res.message || 'Password change failed.', 'error');
  });
}

if (document.getElementById('admin-pass-change-form')) {
  const adminPasswordForm = document.getElementById('admin-pass-change-form');
  adminPasswordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const currentPassword = document.getElementById('admin-curr-pass').value;
    const newPassword = document.getElementById('admin-new-pass').value;
    const confirmPassword = document.getElementById('admin-confirm-pass')?.value || '';
    if (newPassword.length < 12) { showToast('New password must be at least 12 characters.', 'error'); return; }
    if (newPassword !== confirmPassword) { showToast('The new passwords do not match.', 'error'); document.getElementById('admin-confirm-pass')?.focus(); return; }
    if (newPassword === currentPassword) { showToast('Choose a new password different from your current password.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Change Password', message: 'Change your account password?' });
    if (!confirmed) return;
    const res = await api.post('auth/password.php', { current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
    if (res.success) {
      showToast('Password changed.');
      adminPasswordForm.reset();
    } else {
      showToast(res.message || 'Password change failed.', 'error');
    }
  });
}

function bindEvents() {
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

  // Administrator IP allowlist card.
  const adminIpForm = document.getElementById('admin-ip-form');
  const adminIpAddCurrent = document.getElementById('btn-admin-ip-add-current');
  if (adminIpForm) {
    adminIpForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const addressInput = document.getElementById('admin-ip-address');
      const labelInput = document.getElementById('admin-ip-label');
      const address = (addressInput?.value || '').trim();
      if (!address) {
        showToast('Enter an IP address or network first.', 'error');
        return;
      }
      const confirmed = await confirmModal({
        title: 'Add this address?',
        message: `Administrator sign-in will only be allowed from ${address} once any entry exists. Make sure it covers the network you actually use.`,
        confirmLabel: 'Add Address',
      });
      if (!confirmed) return;
      await submitAdminIp(address, (labelInput?.value || '').trim());
      if (addressInput) addressInput.value = '';
      if (labelInput) labelInput.value = '';
    });
  }
  if (adminIpAddCurrent) {
    adminIpAddCurrent.addEventListener('click', async () => {
      const confirmed = await confirmModal({
        title: 'Add your current address?',
        message: 'This adds the address you are connected from right now. It is the safest way to enable the allowlist without locking yourself out.',
        confirmLabel: 'Add My Address',
      });
      if (!confirmed) return;
      await submitAdminIp('auto', 'Added from this browser');
    });
  }
  const adminIpList = document.getElementById('admin-ip-list');
  if (adminIpList) {
    adminIpList.addEventListener('click', async (event) => {
      const toggleButton = event.target.closest('[data-ip-toggle]');
      const removeButton = event.target.closest('[data-ip-remove]');

      if (toggleButton) {
        const id = Number(toggleButton.dataset.ipToggle);
        const isActive = Number(toggleButton.dataset.ipActive) === 1;
        const confirmed = await confirmModal({
          title: isActive ? 'Disable this address?' : 'Enable this address?',
          message: isActive
            ? 'Administrators will no longer be able to sign in from this address.'
            : 'Administrators will be able to sign in from this address again.',
          confirmLabel: isActive ? 'Disable' : 'Enable',
        });
        if (!confirmed) return;
        const res = await api.patch('settings/admin-ip.php', { id, is_active: !isActive });
        if (res.success) {
          showToast(isActive ? 'Address disabled.' : 'Address enabled.', 'success');
          await renderAdminIpList();
        } else {
          showToast(res.message || 'Could not update that address.', 'error');
        }
        return;
      }

      if (removeButton) {
        const id = Number(removeButton.dataset.ipRemove);
        const confirmed = await confirmModal({
          title: 'Remove this address?',
          message: 'Administrators will no longer be able to sign in from this address.',
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        const res = await api.delete('settings/admin-ip.php', { id });
        if (res.success) {
          showToast('Address removed.', 'success');
          await renderAdminIpList();
        } else {
          showToast(res.message || 'Could not remove that address.', 'error');
        }
      }
    });
  }

  const addServiceButton = document.getElementById('btn-modal-service');
  if (addServiceButton) addServiceButton.addEventListener('click', () => openServiceForm());
  if (el.adminAppointmentFilter) el.adminAppointmentFilter.addEventListener('change', renderAdminAppointments);
  if (el.adminServiceCards) el.adminServiceCards.addEventListener('click', async (event) => {
    const pageButton = event.target.closest('[data-service-page]');
    if (pageButton) {
      servicePageByContainer.set(el.adminServiceCards, Number(pageButton.dataset.servicePage));
      renderServiceCards();
      return;
    }
    const editButton = event.target.closest('[data-service-edit]');
    const deleteButton = event.target.closest('[data-service-delete]');
    if (editButton) {
      const service = serviceCatalog.find((item) => Number(item.id) === Number(editButton.dataset.serviceEdit));
      if (service) await openServiceForm(service);
    } else if (deleteButton) {
      await window.deleteService(Number(deleteButton.dataset.serviceDelete));
    }
  });
  if (el.patientServiceCards) el.patientServiceCards.addEventListener('click', async (event) => {
    const pageButton = event.target.closest('[data-service-page]');
    if (pageButton) {
      servicePageByContainer.set(el.patientServiceCards, Number(pageButton.dataset.servicePage));
      renderServiceCards();
      return;
    }
    const bookButton = event.target.closest('[data-service-book]');
    if (!bookButton) return;
    const serviceId = Number(bookButton.dataset.serviceBook);
    if (!Number.isInteger(serviceId) || serviceId <= 0) return;
    await switchView('patient-book');
    if (el.bookServiceSelect) {
      el.bookServiceSelect.value = String(serviceId);
      el.bookServiceSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  // Reports buttons are wired by modules/reports.js.
  initReports();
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
      title: 'Export this report?',
      message: 'A CSV file for ' + from + ' to ' + to + ' will be downloaded.',
      confirmLabel: 'Download',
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
      showToast('Your CSV download has started.');
    });
  });
  const exportPdfButton = document.getElementById('btn-export-pdf');
  if (exportPdfButton) exportPdfButton.addEventListener('click', async () => {
    const from = document.getElementById('report-from')?.value || '';
    const to = document.getElementById('report-to')?.value || '';
    const type = document.getElementById('report-type')?.value || 'appointments';
    if (!from || !to) { showToast('Choose both a start date and an end date.', 'error'); return; }
    if (from > to) { showToast('The start date must be on or before the end date.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Export this report as PDF?', message: 'A PDF report for ' + from + ' to ' + to + ' will be downloaded.', confirmLabel: 'Download PDF' });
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

  // ---- Dentist availability page ----
  const availSelect = document.getElementById('avail-dentist-select');
  if (availSelect) availSelect.addEventListener('change', () => loadDentistAvailability(availSelect.value));

  const availDays = document.getElementById('availability-days');
  if (availDays) {
    // Toggling a weekday enables or disables its two time inputs.
    availDays.addEventListener('change', (event) => {
      const toggle = event.target.closest('[data-avail-toggle]');
      if (!toggle) return;
      const weekday = toggle.getAttribute('data-avail-toggle');
      const row = toggle.closest('.availability-row');
      row?.classList.toggle('is-off', !toggle.checked);
      document.querySelectorAll('[data-avail-start="' + weekday + '"], [data-avail-end="' + weekday + '"]')
        .forEach((input) => { input.disabled = !toggle.checked; });
    });
  }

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
  if (daysOffTbody) {
    daysOffTbody.addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-day-off]');
      if (!button) return;
      const offDate = button.getAttribute('data-remove-day-off');
      availabilityState.daysOff = availabilityState.daysOff.filter((row) => row.off_date !== offDate);
      renderDaysOff();
    });
  }

  const availabilityForm = document.getElementById('availability-form');
  if (availabilityForm) {
    availabilityForm.addEventListener('submit', async (event) => {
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

      const confirmed = await confirmModal({
        title: 'Save availability?',
        message: 'This changes which appointment slots patients can book for this dentist.',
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
    if (!window.matchMedia('(max-width: 768px)').matches) setSidebarOpen(false);
    updateSidebarAccessibility();
  });
  document.querySelectorAll('.nav-link').forEach((link) => {
    link.addEventListener('click', (e) => { e.preventDefault(); switchView(link.getAttribute('data-view')); });
  });
  document.querySelectorAll('[data-navigate]').forEach((button) => {
    button.addEventListener('click', () => switchView(button.getAttribute('data-navigate')));
  });
  document.querySelectorAll('.btn-logout-action').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const confirmed = await confirmModal({ title: 'Log Out', message: 'Are you sure you want to log out?', danger: true });
      if (!confirmed) return;
      await api.post('auth/logout.php');
      window.location.replace(new URL('./login.html', document.baseURI).href);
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
    searchTimer = setTimeout(() => renderGlobalSearch(query), 250);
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
    if (!isSearchDestinationAvailable(target)) {
      searchResults.classList.add('hidden');
      searchInput?.setAttribute('aria-expanded', 'false');
      return;
    }
    if (searchInput) searchInput.value = '';
    searchResults.classList.add('hidden');
    searchInput?.setAttribute('aria-expanded', 'false');
    switchView(target);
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

    notificationButton.disabled = true;
    const markedRead = await api.post('notifications/read.php', { id: notificationId });
    if (!markedRead.success) {
      notificationButton.disabled = false;
      showToast(markedRead.message || 'Could not mark this notification as read.', 'error');
      return;
    }

    notificationButton.disabled = false;
    const item = notificationButton.closest('.notification-item');
    item?.classList.remove('is-unread');
    item?.querySelector('.notification-unread-indicator')?.remove();
    const unreadBadge = el.notifCountBadge;
    if (unreadBadge) {
      const remaining = Math.max(0, (Number(unreadBadge.textContent) || 0) - 1);
      unreadBadge.textContent = String(remaining);
      unreadBadge.classList.toggle('hidden', remaining === 0);
      btnNotifToggle?.setAttribute('aria-label', remaining ? 'Notifications, ' + remaining + ' unread' : 'Notifications');
    }
    lastNotificationSnapshot = null;
    renderNotifications();
    await switchView(targetView);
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
        await renderAdminAppointments();
        await renderAdminTodayAppointments();
        await renderDashboardIfRoleAdminOrDoctor();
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
      const res = await api.patch('appointments/status.php', { id: parseInt(id), status: newStatus });
      if (res.success) {
        showToast(newStatus === 'No-show' ? 'Appointment marked as no-show.' : 'Appointment ' + newStatus.toLowerCase() + '.');
        await renderPatientAppointments();
        await renderAdminAppointments();
        await renderAdminTodayAppointments();
        if (newStatus === 'Completed') {
          // The status endpoint creates the linked record in the same transaction.
          // Refresh both record views so it appears without reopening the section.
          await renderAdminRecords();
          await renderPatientRecords();
        }
        await renderDashboardIfRoleAdminOrDoctor();
        await renderNotifications();
      } else { showToast(res.message || 'Failed to update.', 'error'); }
    });
  }
  if (el.adminRecordsTbody) el.adminRecordsTbody.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-record-action][data-record-id]');
    if (!button) return;
    const id = Number(button.getAttribute('data-record-id'));
    const action = button.getAttribute('data-record-action');
    if (action === 'complete') {
      const confirmed = await confirmModal({ title: 'Complete Clinical Record', message: 'Mark this clinical record as complete?' });
      if (!confirmed) return;
      const result = await api.patch('records/status.php', { id, status: 'Completed' });
      if (!result.success) { showToast(result.message || 'Could not complete this record.', 'error'); return; }
      showToast('Clinical record marked complete.');
      await renderAdminRecords();
    } else if (action === 'archive') {
      const confirmed = await confirmModal({ title: 'Archive Clinical Record', message: 'Move this clinical record to the archive? You can restore it later.', danger: true });
      if (!confirmed) return;
      const result = await api.del('users/delete.php', { id, table: 'dental_records' });
      if (!result.success) { showToast(result.message || 'Could not archive this record.', 'error'); return; }
      showToast('Clinical record moved to archive.');
      await renderAdminRecords();
    }
  });
  // Archive buttons are wired by modules/users.js.
  initUsers({
    onRestored: async () => {
      await renderAdminAppointments();
      await renderAdminTodayAppointments();
      await renderAdminRecords();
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
function setSidebarOpen(open) {
  const sidebar = document.getElementById('app-sidebar');
  if (!sidebar) return;
  const isMobile = window.matchMedia('(max-width: 768px)').matches;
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
  const isMobile = window.matchMedia('(max-width: 768px)').matches;
  const isOpen = sidebar.classList.contains('show-sidebar');
  const hiddenFromAccessTree = isMobile && !isOpen;
  if (hiddenFromAccessTree && sidebar.contains(document.activeElement)) toggle?.focus();
  sidebar.inert = hiddenFromAccessTree;
  sidebar.setAttribute('aria-hidden', String(hiddenFromAccessTree));
  if (toggle) toggle.setAttribute('aria-expanded', String(isOpen));
}
function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text ?? ''; return div.innerHTML; }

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
  const id = location.hash.startsWith('#view-') ? location.hash.slice(6) : '';
  const current = document.querySelector('.page-view.active')?.id.replace('view-', '');
  if (!id || id === current || !document.getElementById('view-' + id)) return;
  await switchView(id, { push: false });
  const now = document.querySelector('.page-view.active')?.id.replace('view-', '');
  if (now && now !== id) history.replaceState(null, '', '#view-' + now);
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
    window.location.replace(new URL('./login.html', document.baseURI).href);
  }
});

// Load clinic details for the public-facing blocks on the patient pages.
import { loadClinicInfo } from './clinic-info.js?v=2';
loadClinicInfo();
