// scripts/modules/users.js - the Users & Roles page.
//
// Extracted from portal.js. Covers listing accounts, the create-account modal
// and the archive page, which also deals in records rather than only users.

import { api, showToast, openModal, escapeHtml } from '../portal-context.js?v=9';
import { confirmModal } from '../portal-context.js?v=9';
import { createPager } from '../pagination.js?v=1';
import { nameError, phoneError, emailError, dobCheck, isoToMdy, bindDigitsOnly, bindDobMask } from '../account-validation.js?v=2';
import { setRowsLoading } from '../loading.js?v=3';

const ROLE_LABELS = { 'super-admin': 'Super Admin', secretary: 'Secretary', patient: 'Patient' };
let archiveRequest = 0;
const usersPager = createPager({
  bottom: 'admin-users-bottom-pagination', top: 'admin-users-top-pagination',
  noun: 'accounts', label: 'Account pages', onChange: () => renderAdminUsers(),
});
const archivePager = createPager({
  bottom: 'archive-bottom-pagination', top: 'archive-top-pagination',
  noun: 'archived records', nounSingular: 'archived record', label: 'Archive pages', onChange: () => renderArchives(),
});
// Each archive category (record type) remembers its own page.
const archivePageByType = new Map();
let archiveType = null;



// ---------------------------------------------------------------- users list

/** Paint the users table. */
export async function renderAdminUsers() {
  const tbody = document.getElementById('admin-users-body');
  if (!tbody) return;
  const rowsLoaded = setRowsLoading(tbody, 7, 'Loading users…');

  const params = new URLSearchParams(usersPager.params());
  const q = document.getElementById('admin-users-search')?.value.trim() || '';
  const from = document.getElementById('admin-users-date-from')?.value || '';
  const to = document.getElementById('admin-users-date-to')?.value || '';
  if (q) params.set('q', q);
  if (from) params.set('date_from', from);
  if (to) params.set('date_to', to);
  const res = await api.get('users/list.php?' + params.toString());
  rowsLoaded();
  const pagination = res.meta?.pagination || res.pagination || null;
  if (!res.success) {
    tbody.innerHTML = '<tr><td colspan="7">Could not load users.</td></tr>';
    usersPager.update(null);
    showToast(res.message || 'Failed to load users.', 'error');
    return;
  }

  const users = res.data || [];
  if (usersPager.update(pagination, users.length)) return;
  if (!users.length) {
    const filtered = ['admin-users-search', 'admin-users-date-from', 'admin-users-date-to'].some((id) => document.getElementById(id)?.value);
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">' + (filtered ? 'No accounts match these filters.' : 'No accounts yet.') + '</td></tr>';
    return;
  }

  usersById = new Map(users.map((u) => [Number(u.id), u]));
  const rowBase = usersPager.offset();
  tbody.innerHTML = users.map((u, index) => '<tr>' +
    '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
    '<td>' + (u.role === 'patient'
      ? '<button type="button" class="text-link-button all-accounts-patient-link" data-patient-profile="' + Number(u.id) + '">' + escapeHtml(u.full_name) + '</button>'
      : escapeHtml(u.full_name)) + '</td>' +
    '<td>' + escapeHtml(u.email) + '</td>' +
    '<td>' + escapeHtml(ROLE_LABELS[u.role] || u.role) + '</td>' +
    '<td>' + escapeHtml(u.phone_number || 'Not provided') + '</td>' +
    '<td>' + escapeHtml((u.created_at || '').slice(0, 10)) + '</td>' +
    '<td><div class="action-links">' +
      '<button type="button" class="action-link action-link--blue" data-user-edit="' + Number(u.id) + '" aria-label="Edit ' + escapeHtml(u.full_name) + '">Edit</button>' +
      (u.is_self ? '' : '<button type="button" class="action-link action-link--red" data-user-delete="' + Number(u.id) + '" aria-label="Delete ' + escapeHtml(u.full_name) + '">Delete</button>') +
    '</div></td>' +
    '</tr>').join('');
}

// ------------------------------------------------------- edit / delete

let usersById = new Map();

/** The ID shown to staff: the patient ID when the account has one. */
function accountIdLabel(user) {
  return user.patient_code ? String(user.patient_code) : '#' + Number(user.id);
}

function editField(id, label, value, attrs = '') {
  return '<div class="form-group"><label for="' + id + '">' + label + '</label>' +
    '<input type="text" id="' + id + '" value="' + escapeHtml(value ?? '') + '" ' + attrs + ' aria-describedby="' + id + '-error">' +
    '<span class="field-error" id="' + id + '-error"></span></div>';
}

/** Edit an account. Only changed fields are sent, so old data in untouched
 *  fields never blocks saving; changed fields use the Sign Up rules. */
async function openEditUserModal(id) {
  const user = usersById.get(Number(id));
  if (!user) return;
  const isPatient = user.role === 'patient';
  let original = { full_name: user.full_name || '', email: user.email || '', phone_number: user.phone_number || '' };
  if (isPatient) {
    const profile = await api.get('users/patient-profile.php?id=' + Number(user.id));
    if (!profile.success) { showToast(profile.message || 'Could not load this account.', 'error'); return; }
    const p = profile.data || {};
    original = {
      ...original,
      emergency_contact: p.emergency_contact || '',
      emergency_contact_phone: p.emergency_contact_phone || '',
      date_of_birth: isoToMdy(p.date_of_birth || ''),
    };
  }
  const fields = [
    ['full_name', 'edit-user-name', 'Full name', (v) => nameError(v, 'Full name', 100), 'maxlength="100"'],
    ['email', 'edit-user-email', 'Email address', (v) => emailError(v), 'maxlength="150" autocomplete="off"'],
    ['phone_number', 'edit-user-phone', 'Phone number', (v) => phoneError(v, 'Phone number'), 'placeholder="09171234567"'],
  ];
  if (isPatient) {
    fields.push(
      ['emergency_contact', 'edit-user-emergency', 'Emergency contact person', (v) => nameError(v, 'Emergency contact person', 150), 'maxlength="150"'],
      ['emergency_contact_phone', 'edit-user-emergency-phone', 'Emergency contact number', (v) => phoneError(v, 'Emergency contact number'), 'placeholder="09171234567"'],
      ['date_of_birth', 'edit-user-dob', 'Date of birth', (v) => dobCheck(v).error, 'placeholder="MM/DD/YYYY"'],
    );
  }
  const body = '<p class="text-sub">' + escapeHtml((ROLE_LABELS[user.role] || user.role) + ' · ID ' + accountIdLabel(user)) +
    '. Only the fields you change are checked and saved.</p>' +
    fields.map(([key, inputId, label, , attrs]) => editField(inputId, label, original[key], attrs)).join('');

  const opened = openModal('Edit account · ID ' + accountIdLabel(user), body, [
    { text: 'Cancel', value: false, class: 'btn-outline' },
    {
      text: 'Save changes',
      class: 'btn-primary',
      value: async () => {
        const payload = { id: Number(user.id) };
        let valid = true;
        fields.forEach(([key, inputId, , rule]) => {
          const input = document.getElementById(inputId);
          const value = (input?.value || '').trim();
          const errorEl = document.getElementById(inputId + '-error');
          if (errorEl) errorEl.textContent = '';
          input?.setAttribute('aria-invalid', 'false');
          if (value === String(original[key] || '').trim()) return; // untouched
          const message = rule(value);
          if (message) {
            if (errorEl) errorEl.textContent = message;
            input?.setAttribute('aria-invalid', 'true');
            valid = false;
            return;
          }
          payload[key] = value;
        });
        if (!valid) return false;
        if (Object.keys(payload).length === 1) { showToast('No changes to save.', 'info'); return true; }
        const res = await api.patch('users/update.php', payload);
        if (!res.success) {
          const serverFields = res.data?.fields && typeof res.data.fields === 'object' ? res.data.fields : {};
          let shown = false;
          fields.forEach(([key, inputId]) => {
            if (!serverFields[key]) return;
            const errorEl = document.getElementById(inputId + '-error');
            if (errorEl) { errorEl.textContent = String(serverFields[key]); shown = true; }
            document.getElementById(inputId)?.setAttribute('aria-invalid', 'true');
          });
          if (!shown) showToast(res.message || 'Could not save the changes.', 'error');
          return false;
        }
        showToast('Account updated.');
        renderAdminUsers();
        return true;
      },
    },
  ]);
  // Same typing masks as Sign Up.
  bindDigitsOnly(document.getElementById('edit-user-phone'), 11);
  bindDigitsOnly(document.getElementById('edit-user-emergency-phone'), 11);
  bindDobMask(document.getElementById('edit-user-dob'));
  await opened;
}

/** Delete = deactivate: the account is hidden and cannot sign in; its data stays. */
async function confirmDeleteUser(id) {
  const user = usersById.get(Number(id));
  if (!user) return;
  const confirmed = await confirmModal({
    title: 'Delete account?',
    message: 'Delete ' + (user.full_name || 'this account') + ' (ID ' + accountIdLabel(user) + ')? The account will be deactivated: it is hidden and can no longer sign in. Its appointments, records and payments are kept, and it can be restored from Archived Records.',
    danger: true,
    confirmLabel: 'Delete account',
  });
  if (!confirmed) return;
  const res = await api.del('users/delete.php', { id: Number(user.id), table: 'users' });
  if (!res.success) { showToast(res.message || 'Could not delete this account.', 'error'); return; }
  showToast('Account deleted (deactivated).');
  await renderAdminUsers();
}

/** Open the create-account modal. Only patient login accounts can be created. */
export function openCreateUserModal() {
  const body = '' +
    '<div class="form-group"><label for="new-user-name">Full name</label>' +
    '<input type="text" id="new-user-name" placeholder="Juan Dela Cruz" required></div>' +
    '<div class="form-group"><label for="new-user-email">Email</label>' +
    '<input type="email" id="new-user-email" placeholder="name@example.com" required></div>' +
    '<div class="form-group"><label for="new-user-role">Role</label>' +
    '<select id="new-user-role"><option value="patient" selected>Patient</option></select>' +
    '<span class="field-hint">Only patient accounts can sign in. Clinic dentists are added on the Availability page.</span></div>' +
    '<div class="form-group"><label for="new-user-phone">Phone number (optional)</label>' +
    '<input type="text" id="new-user-phone" placeholder="09XXXXXXXXX"></div>' +
    '<div class="form-group"><label for="new-user-password">Temporary password</label>' +
    '<input type="password" id="new-user-password" placeholder="Enter a temporary password" minlength="12" maxlength="72" required></div>';

  openModal('Create account', body, [
    { text: 'Cancel', value: false, class: 'btn-outline' },
    {
      text: 'Create account',
      class: 'btn-primary',
      value: async () => {
        const payload = {
          full_name: document.getElementById('new-user-name')?.value.trim() || '',
          email: document.getElementById('new-user-email')?.value.trim() || '',
          role: 'patient',
          phone_number: document.getElementById('new-user-phone')?.value.trim() || '',
          password: document.getElementById('new-user-password')?.value || '',
        };
        const passwordBytes = new TextEncoder().encode(payload.password).length;
        if (!payload.full_name || !payload.email || passwordBytes < 12) {
          showToast('Full name, email and a password of at least 12 characters are required.', 'error');
          return false;
        }
        if (passwordBytes > 72) {
          showToast('Password must not exceed 72 characters.', 'error');
          return false;
        }
        const res = await api.post('users/create.php', payload);
        if (res.success) {
          showToast('Account created.');
          await renderAdminUsers();
        } else {
          showToast(res.message || 'Could not create the account.', 'error');
        }
        return false;
      },
    },
  ]);
}

// ------------------------------------------------------------------ archives

/** Paint the archive table. Entries arrive as a JSON snapshot of the row. */
export async function renderArchives() {
  const tbody = document.getElementById('admin-archives-tbody');
  if (!tbody) return;
  const requestId = ++archiveRequest;
  const table = document.getElementById('archive-type-filter')?.value || '';
  if (archiveType !== null && archiveType !== table) {
    archivePageByType.set(archiveType, archivePager.page);
    archivePager.setPage(archivePageByType.get(table) || 1);
  }
  archiveType = table;
  const params = new URLSearchParams({
    ...archivePager.params(),
    q: document.getElementById('archive-search')?.value.trim() || '',
    table,
    date_from: document.getElementById('archive-date-from')?.value || '',
    date_to: document.getElementById('archive-date-to')?.value || '',
  });
  const res = await api.get('archives/list.php?' + params.toString());
  if (requestId !== archiveRequest) return;
  if (!res.success) { showToast(res.message || 'Failed to load archive.', 'error'); archivePager.update(null); return; }

  const entries = res.data || [];
  if (archivePager.update(res.meta?.pagination, entries.length)) return;
  if (!entries.length) {
    const filtered = ['archive-search', 'archive-type-filter', 'archive-date-from', 'archive-date-to'].some((id) => document.getElementById(id)?.value);
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">' + (filtered ? 'No archived records match these filters.' : 'The archive is empty.') + '</td></tr>';
    return;
  }

  const rowBase = archivePager.offset();
  tbody.innerHTML = entries.map((entry, index) => {
    const record = entry.record_data || {};
    let summary;
    if (entry.original_table === 'appointments') {
      summary = [record.appointment_date, record.time_slot, record.status].filter(Boolean).join(' · ');
    } else if (entry.original_table === 'users') {
      summary = record.email || '';
    } else if (entry.original_table === 'services') {
      summary = '';
    } else if (entry.original_table === 'dentists' || entry.original_table === 'dental_records') {
      summary = '';
    } else {
      summary = record.full_name || record.treatment_procedure || ('Record ID ' + entry.record_id);
    }
    const isService = entry.original_table === 'services';
    const patientName = record.patient_name || (entry.original_table === 'users' ? record.full_name : '') || '—';
    const patientId = Number(record.patient_id || (entry.original_table === 'users' && record.role === 'patient' ? entry.record_id : 0));
    const dentistName = record.dentist_name || (entry.original_table === 'dentists' ? record.full_name : '') || '—';
    const serviceName = record.service_name || record.treatment_procedure || record.service_name_snapshot || '—';
    const recordCell = isService
      ? '<strong>Service: ' + escapeHtml(record.service_name || 'Dental service') + '</strong>' +
        '<div class="text-sub">Price: ₱' + Number(record.price || 0).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) +
        ' · Duration: ' + (Number(record.duration_minutes) > 0 ? Number(record.duration_minutes) + ' minutes' : 'Not specified') +
        ' · ' + (Number(record.is_active) === 0 ? 'Inactive before archive' : 'Active before archive') + '</div>' +
        (record.description ? '<div class="text-sub">' + escapeHtml(record.description) + '</div>' : '')
      : '<strong>Patient: ' + (patientId > 0
        ? '<button type="button" class="text-link-button archive-patient-link" data-patient-profile="' + patientId + '">' + escapeHtml(patientName) + '</button>'
        : escapeHtml(patientName)) + '</strong><div class="text-sub">Selected dentist: ' + escapeHtml(dentistName) + ' · Service performed: ' + escapeHtml(serviceName) + '</div>' +
        (summary ? '<div class="text-sub">' + escapeHtml(summary) + '</div>' : '');
    return '<tr>' +
      '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
      '<td>' + escapeHtml(String(entry.original_table || '').replaceAll('_', ' ')) + '</td>' +
      '<td>' + recordCell + '</td>' +
      '<td>' + escapeHtml(entry.deleted_at || '') + '</td>' +
      '<td><div class="action-links"><button type="button" class="action-link action-link--green" data-archive-restore="' + Number(entry.id) + '" data-archive-table="' + escapeHtml(entry.original_table || '') + '">Restore</button>' +
      (entry.restore_only ? '' : '<button type="button" class="action-link action-link--red" data-archive-purge="' + Number(entry.id) + '" data-archive-table="' + escapeHtml(entry.original_table || '') + '">Delete permanently</button>') + '</div></td>' +
      '</tr>';
  }).join('');
}

// ------------------------------------------------------------------- wiring

/** Wire the Users & Roles page and the archive buttons.
 *
 *  onRestored is called after a successful restore because the archive page can
 *  bring back an appointment or a clinical record, which the other admin tables
 *  also show. portal.js passes a refresher so those tables stay in step.
 */
export function initUsers({ onRestored } = {}) {
  const createButton = document.getElementById('btn-create-user');
  if (createButton) createButton.addEventListener('click', openCreateUserModal);

  document.getElementById('admin-users-body')?.addEventListener('click', (event) => {
    const editButton = event.target.closest('[data-user-edit]');
    if (editButton) { openEditUserModal(editButton.dataset.userEdit); return; }
    const deleteButton = event.target.closest('[data-user-delete]');
    if (deleteButton) confirmDeleteUser(deleteButton.dataset.userDelete);
  });

  let usersFilterTimer;
  const applyUsersFilters = () => { clearTimeout(usersFilterTimer); usersPager.reset(); usersFilterTimer = setTimeout(renderAdminUsers, 180); };
  document.getElementById('admin-users-search')?.addEventListener('input', applyUsersFilters);
  ['admin-users-date-from', 'admin-users-date-to'].forEach((id) => document.getElementById(id)?.addEventListener('change', applyUsersFilters));

  const archiveBody = document.getElementById('admin-archives-tbody');
  const search = document.getElementById('archive-search');
  const type = document.getElementById('archive-type-filter');
  const from = document.getElementById('archive-date-from');
  const to = document.getElementById('archive-date-to');
  let filterTimer;
  // Search and dates start again at page 1 in every category; switching the
  // record type (category) returns to the page that category was on.
  const applyFilters = () => { clearTimeout(filterTimer); archivePager.reset(); archivePageByType.clear(); filterTimer = setTimeout(renderArchives, 180); };
  [search, from, to].forEach((control) => control?.addEventListener(control === search ? 'input' : 'change', applyFilters));
  type?.addEventListener('change', () => { clearTimeout(filterTimer); renderArchives(); });
  if (!archiveBody) return;

  archiveBody.addEventListener('click', async (event) => {
    const restoreButton = event.target.closest('button[data-archive-restore]');
    const purgeButton = event.target.closest('button[data-archive-purge]');

    if (restoreButton) {
      const id = Number(restoreButton.getAttribute('data-archive-restore'));
      const confirmed = await confirmModal({
        title: 'Restore Archived Record',
        message: 'Restore this record from the archive?',
        confirmLabel: 'Restore',
      });
      if (!confirmed) return;

      const res = await api.post('archives/restore.php', { id });
      if (!res.success) { showToast(res.message || 'Could not restore this record.', 'error'); return; }
      if (restoreButton.dataset.archiveTable === 'services') {
        try { localStorage.setItem('br-dental-service-catalog-updated', String(Date.now())); } catch { /* storage can be disabled */ }
      }
      showToast('Record restored.');
      await renderArchives();
      if (typeof onRestored === 'function') await onRestored();
      return;
    }

    if (purgeButton) {
      const id = Number(purgeButton.getAttribute('data-archive-purge'));
      const confirmed = await confirmModal({
        title: 'Delete Permanently',
        message: 'This permanently deletes the archived record and cannot be undone. Continue?',
        confirmLabel: 'Delete permanently',
        danger: true,
      });
      if (!confirmed) return;

      // The API requires the literal word DELETE as a second safeguard.
      const res = await api.post('archives/hard-delete.php', { id, confirm: 'DELETE' });
      if (!res.success) { showToast(res.message || 'Could not permanently delete this record.', 'error'); return; }
      if (purgeButton.dataset.archiveTable === 'services') {
        try { localStorage.setItem('br-dental-service-catalog-updated', String(Date.now())); } catch { /* storage can be disabled */ }
      }
      showToast('Archived record permanently deleted.');
      await renderArchives();
    }
  });
}
