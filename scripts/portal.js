// scripts/portal.js - API-driven portal (patient / doctor / super-admin)
// Replaces localStorage demo state with real backend database calls.
// All mutations require confirmModal + go through API endpoints (PDO, prepared statements).

import { api, setCsrfToken } from './api.js?v=9';
import { confirmModal, openModal, closeModal } from './modal.js?v=11';
import { bindPatientAppointmentActions } from './patient-appointment-actions.js?v=1';
import { showToast } from './toast.js';
import { setLanguage, t } from './i18n.js?v=6';
import { escapeHtml } from './escape.js';
import { renderReport, initReports } from './modules/reports.js?v=2';
import { renderActivityLog, initActivityLog } from './modules/activity.js?v=2';
import { renderAdminUsers, openCreateUserModal, renderArchives, initUsers } from './modules/users.js?v=2';
import { renderAdminRecords, initRecords } from './modules/records.js?v=2';
import { renderAdminDentists, initAvailability } from './modules/availability.js?v=2';
import {
  renderPatientProfile, renderPatientSettings, initProfile,
  profileFormIsDirty, resetProfileEdit,
} from './modules/profile.js?v=2';
import { createNotifications } from './modules/notifications.js?v=1';
import { renderAdminIpList, bindAdminIp } from './modules/admin-ip.js?v=1';
import { renderGlobalSearch, isDestinationAvailable } from './modules/search.js?v=1';
import { createAppointments } from './modules/appointments.js?v=1';
import { createBooking } from './modules/booking.js?v=1';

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
let notificationsApi = null;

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
  refreshNotifications: () => renderNotifications(),
});

const bookingApi = createBooking({
  getServiceCatalog: () => serviceCatalog,
  onBooked: async () => { await switchView('patient-appointments'); },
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
}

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

  bindAdminIp();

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
  // The Dental Record page lives in modules/records.js.
  initRecords({ role, dentistInfo });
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
