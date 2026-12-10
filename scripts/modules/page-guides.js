// scripts/modules/page-guides.js - Dismissible quick guides (admin + patient).
// Toggle stored in localStorage: br_page_guides = 'on' | 'off'

const STORAGE_KEY = 'br_page_guides';

const GUIDES = {
  // ---- Admin (super-admin) ----
  'admin-dashboard': {
    title: 'Dashboard quick guide',
    body: 'Monitor total patients, today’s appointments, active dentists, and pending approvals at a glance. Upcoming appointments appear below the KPIs — open Appointments to approve or complete visits.',
  },
  'admin-appointments': {
    title: 'Appointments quick guide',
    body: 'Confirm Pending requests (Approve), reschedule, mark Completed after the visit, or Cancel / No-show. Patients only cancel their own bookings; you handle staff-side status changes.',
  },
  'admin-patients': {
    title: 'Patients quick guide',
    body: 'Every self-registered patient appears here. Click a name to view contact details, emergency info, next appointment, and latest treatment. Use the search box to filter by name or email.',
  },
  'admin-records': {
    title: 'Dental Record quick guide',
    body: 'Log structured clinical notes: pick a registered patient (A–Z), chart treated teeth, diagnosis, materials, and optional follow-up date. Follow-up dates create tasks in the Follow-ups tab. Click a patient name to open their profile.',
  },
  'admin-services': {
    title: 'Services quick guide',
    body: 'Add or edit procedures, set prices in Philippine pesos (₱), and configure estimated duration in minutes. Only active services appear in patient booking.',
  },
  'admin-followups': {
    title: 'Follow-ups quick guide',
    body: 'Track post-op check-ins and recalls. Create tasks from here or automatically from a dental record’s follow-up date. Mark Done when outreach is complete, or Cancel/Reopen as needed.',
  },
  'admin-reports': {
    title: 'Reports quick guide',
    body: 'Choose a date range and report type, then Filter. Export a locked Excel workbook or a PDF, or print. Reports cover appointments by status, per service, per dentist, new patients, and cancellations/no-shows.',
  },
  'admin-dentists': {
    title: 'Availability quick guide',
    body: 'Checking days and setting hours controls which doctors and time slots patients see when booking. All days unchecked = Unavailable (On Leave). Use “Set all days off” for leave, then Save.',
  },
  'admin-users': {
    title: 'Users & Roles quick guide',
    body: 'Patients register publicly. The Super Admin provisions staff accounts; Secretary signs in with mandatory MFA and has access only to assigned clinic operations. Archive removes accounts without hard-deleting history.',
  },
  'admin-archives': {
    title: 'Archive quick guide',
    body: 'Soft-deleted records are stored safely here. Search, then Restore to bring a record back, or permanently delete only when you are sure.',
  },
  'admin-activity': {
    title: 'Activity Log quick guide',
    body: 'Every admin action is tracked for auditing and accountability — logins, status changes, record edits, and more. Filter by action, user, or date range.',
  },
  'admin-settings': {
    title: 'Settings quick guide',
    body: 'Update clinic contact details and operating hours here. These feed the public site and booking rules. Administrator Access and two-factor authentication (authenticator setup key) are also managed on this page.',
  },

  // ---- Patient portal ----
  'patient-home': {
    title: 'Welcome to your care space',
    body: 'Book an appointment, see your next visit, and explore services. Use the menu at the top to open Services, Dentists, or My Visits & Records.',
  },
  'patient-services': {
    title: 'Services quick guide',
    body: 'Browse active treatments with prices and estimated duration. Click Book an Appointment to start a booking with that service.',
  },
  'patient-book': {
    title: '',
    body: 'Choose a service, then a dentist, then a date and time slot. Only dentists with an active schedule appear. Submit sends a Pending request — the clinic will approve it.',
  },
  'patient-appointments': {
    title: 'My Appointments',
    body: 'Track Pending, Approved, and past visits. You can cancel or reschedule while an appointment is still Pending or Approved.',
  },
  'patient-dentists': {
    title: '',
    body: 'See the clinic’s dentist directory used for booking. Dentists marked Unavailable cannot be selected for new appointments.',
  },
  'patient-profile': {
    title: 'My profile',
    body: 'View and edit your name, phone, emergency contact, address, and date of birth. Keep phone number current so the clinic can reach you.',
  },
  'patient-settings': {
    title: 'Account settings',
    body: 'Change language, password, notification preferences, and display (text size / dark mode). Your sign-in email cannot be changed here.',
  },
};

function guidesEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function setGuidesEnabled(on) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
  } catch { /* private mode */ }
  document.documentElement.setAttribute('data-page-guides', on ? 'on' : 'off');
}

/** Inject or refresh the guide banner for the active view (admin or patient). */
export function showPageGuide(viewId) {
  if (!viewId) return;
  const view = document.getElementById('view-' + viewId);
  if (!view) return;

  view.querySelectorAll('.page-guide').forEach((el) => el.remove());
  if (!guidesEnabled()) return;

  const guide = GUIDES[viewId];
  if (!guide) return;

  const banner = document.createElement('div');
  banner.className = 'page-guide';
  banner.setAttribute('role', 'note');
  banner.innerHTML =
    '<div class="page-guide__icon" aria-hidden="true">?</div>' +
    '<div class="page-guide__body">' +
      '<strong class="page-guide__title"></strong>' +
      '<p class="page-guide__text"></p>' +
    '</div>' +
    '<button type="button" class="page-guide__dismiss" aria-label="Hide this guide">Hide guide</button>';
  banner.querySelector('.page-guide__title').textContent = guide.title;
  banner.querySelector('.page-guide__title').hidden = !guide.title;
  banner.querySelector('.page-guide__text').textContent = guide.body;
  banner.querySelector('.page-guide__dismiss').addEventListener('click', () => {
    setGuidesEnabled(false);
    updateGuidesToggle(false);
    banner.remove();
    showToastGuide('Page guides hidden. Turn them back on from the account menu.');
  });

  const header = view.querySelector('.page-header');
  if (header && header.nextSibling) {
    header.parentNode.insertBefore(banner, header.nextSibling);
  } else if (header) {
    header.after(banner);
  } else {
    view.prepend(banner);
  }
}

function showToastGuide(message) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast toast-info';
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

export function updateGuidesToggle(enabled) {
  document.querySelectorAll('[data-guides-toggle]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(enabled));
    const label = btn.querySelector('[data-guides-toggle-label]');
    if (label) label.textContent = enabled ? 'Hide page guides' : 'Show page guides';
  });
}

/** Wire the account-menu toggle once the shell has rendered (admin or patient). */
export function initPageGuides() {
  const enabled = guidesEnabled();
  document.documentElement.setAttribute('data-page-guides', enabled ? 'on' : 'off');
  updateGuidesToggle(enabled);

  document.querySelectorAll('[data-guides-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = !guidesEnabled();
      setGuidesEnabled(next);
      updateGuidesToggle(next);
      showToastGuide(next ? 'Page guides shown.' : 'Page guides hidden.');
      const active = document.querySelector('.page-view.active');
      if (active?.id?.startsWith('view-')) {
        showPageGuide(active.id.replace(/^view-/, ''));
      } else {
        document.querySelectorAll('.page-guide').forEach((el) => el.remove());
      }
    });
  });
}

export { GUIDES, guidesEnabled };
