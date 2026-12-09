// scripts/modules/search.js - global header search panel.
//
// Role powers encoded here (must match api/search/global.php):
//
// Super admin
//   - all appointments (patient, service, status, date)
//   - all patient accounts
//   - active + inactive services (staff catalog)
//   - dentist directory (availability management)
//
// Patient
//   - own appointments only
//   - active services (booking catalog)
//   - dentist directory (booking)
//   - own profile only — never other patients
import { api, escapeHtml } from '../portal-context.js?v=5';

const MAX_ITEMS_PER_GROUP = 6;

function truncate(text, max = 90) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

function formatPrice(price) {
  if (price === null || price === undefined || price === '') return '';
  const n = Number(price);
  if (!Number.isFinite(n)) return '';
  return '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/**
 * True when this role can open the destination view.
 * Checks the live DOM (section + visible nav / profile menu), not a hard-coded list.
 */
function isDestinationAvailable(target, role) {
  if (!target || !document.getElementById('view-' + target)) return false;

  // Must be a view this role's shell allows (patient-* vs admin-*).
  if (role === 'patient' && !target.startsWith('patient-')) return false;
  if (role !== 'patient' && !target.startsWith('admin-')) return false;

  const navLink = document.querySelector('.nav-link[data-view="' + target + '"]');
  if (navLink && navLink.closest('li')) {
    const li = navLink.closest('li');
    if (getComputedStyle(li).display !== 'none' && !li.hidden) return true;
  }

  // Profile / settings live in the account menu rather than the sidebar.
  const prefix = role === 'patient' ? 'patient-' : 'admin-';
  return Array.from(document.querySelectorAll('.profile-dropdown-item[data-view-target]'))
    .some((item) => prefix + item.getAttribute('data-view-target') === target);
}

/** Build role-correct groups from API data. */
function buildSearchGroups(data, role) {
  const isAdmin = role === 'super-admin';

  if (isAdmin) {
    return [
      {
        title: 'Appointments',
        target: 'admin-appointments',
        hint: 'Open appointments',
        items: (data.appointments || []).map((item) => ({
          label: [item.appointment_date, item.time_slot].filter(Boolean).join(' at ') || 'Appointment',
          detail: truncate([item.patient_name, item.service_name, item.status].filter(Boolean).join(' · ')),
          meta: item.id ? { type: 'appointment', id: Number(item.id) } : null,
        })),
      },
      {
        title: 'Patients',
        target: 'admin-patients',
        hint: 'Open patient profile',
        items: (data.patients || []).map((item) => ({
          label: item.full_name || 'Patient',
          detail: truncate(item.email || ''),
          meta: item.id ? { type: 'patient', id: Number(item.id) } : null,
        })),
      },
      {
        title: 'Services',
        target: 'admin-services',
        hint: 'Open services',
        items: (data.services || []).map((item) => ({
          label: item.service_name || 'Service',
          detail: truncate([formatPrice(item.price), item.description].filter(Boolean).join(' · ')),
          meta: null,
        })),
      },
      {
        title: 'Dentists',
        target: 'admin-dentists',
        hint: 'Open availability',
        items: (data.dentists || []).map((item) => ({
          label: item.full_name || 'Dentist',
          detail: truncate(item.specialization || 'Clinic directory'),
          meta: item.id ? { type: 'dentist', id: Number(item.id) } : null,
        })),
      },
    ];
  }

  // Patient power: own data + public booking catalog only.
  return [
    {
      title: 'My appointments',
      target: 'patient-appointments',
      hint: 'Open my appointments',
      items: (data.appointments || []).map((item) => ({
        label: [item.appointment_date, item.time_slot].filter(Boolean).join(' at ') || 'Appointment',
        detail: truncate([item.service_name, item.dentist_name, item.status].filter(Boolean).join(' · ')),
        meta: item.id ? { type: 'appointment', id: Number(item.id) } : null,
      })),
    },
    {
      title: 'Services',
      target: 'patient-services',
      hint: 'Browse services',
      items: (data.services || []).map((item) => ({
        label: item.service_name || 'Service',
        detail: truncate([formatPrice(item.price), item.description].filter(Boolean).join(' · ')),
        meta: null,
      })),
    },
    {
      title: 'Dentists',
      target: 'patient-dentists',
      hint: 'Meet our dentists',
      items: (data.dentists || []).map((item) => ({
        label: item.full_name || 'Dentist',
        detail: truncate(item.specialization || ''),
        meta: item.id ? { type: 'dentist', id: Number(item.id) } : null,
      })),
    },
    {
      title: 'My profile',
      target: 'patient-profile',
      hint: 'Open my profile',
      items: (data.patients || []).map((item) => ({
        label: item.full_name || 'My profile',
        detail: truncate(item.email || ''),
        meta: null,
      })),
    },
  ];
}

function renderGroupsHtml(groups, role) {
  return groups.map((group) => {
    const limited = group.items.slice(0, MAX_ITEMS_PER_GROUP);
    const extra = group.items.length - limited.length;
    const rows = limited.map((item, index) => {
      const meta = item.meta
        ? ` data-meta-type="${escapeHtml(item.meta.type)}" data-meta-id="${Number(item.meta.id)}"`
        : '';
      return '<button type="button" class="global-search-result" data-search-view="' +
        escapeHtml(group.target) + '" data-group-index="' + index + '"' + meta + '>' +
        '<strong>' + escapeHtml(item.label || '') + '</strong>' +
        (item.detail ? '<span>' + escapeHtml(item.detail) + '</span>' : '') +
        '</button>';
    }).join('');
    const more = extra > 0
      ? '<p class="global-search-more">+' + extra + ' more — refine your search</p>'
      : '';
    return '<section class="global-search-group">' +
      '<h3>' + escapeHtml(group.title) + '</h3>' +
      rows + more +
      '</section>';
  }).join('');
}

/** Render global search results for the current role. */
export async function renderGlobalSearch(query, role) {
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
  // Ignore stale responses if the user kept typing.
  if (document.getElementById('global-search-input')?.value.trim() !== term) return;

  if (!res.success) {
    panel.innerHTML = '<div class="global-search-message">' +
      escapeHtml(res.message || 'Search failed.') + '</div>';
    return;
  }

  const data = res.data || {};
  const groups = buildSearchGroups(data, role)
    .filter((group) => group.items.length && isDestinationAvailable(group.target, role));

  if (!groups.length) {
    panel.innerHTML = '<div class="global-search-message">' +
      (role === 'patient'
        ? 'No matches in your appointments, services, or dentists.'
        : 'No matches found.') +
      '</div>';
    return;
  }

  panel.innerHTML = renderGroupsHtml(groups, role);
  panel.setAttribute('data-role', role);
}

export { isDestinationAvailable, buildSearchGroups };
