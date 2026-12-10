// scripts/modules/users.js - the Users & Roles page.
//
// Extracted from portal.js. Covers listing accounts, the create-account modal
// and the archive page, which also deals in records rather than only users.

import { api, showToast, openModal, escapeHtml } from '../portal-context.js?v=6';
import { confirmModal } from '../portal-context.js?v=6';

const ROLE_LABELS = { 'super-admin': 'Super Admin', secretary: 'Secretary', patient: 'Patient' };
let archivePage = 1;
let archiveRequest = 0;
let usersPage = 1;
const USERS_PAGE_SIZE = 50;

function archivePagination(page, pages) {
  if (pages <= 1) return '';
  const numbers = [...new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  let previous = 0;
  const links = numbers.map((n) => {
    const gap = n - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
    previous = n;
    return gap + '<button type="button" class="pagination-page' + (n === page ? ' is-active' : '') + '" data-archive-page="' + n + '"' + (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
  }).join('');
  return '<button type="button" class="pagination-page" data-archive-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>‹</button>' + links + '<button type="button" class="pagination-page" data-archive-page="' + Math.min(pages, page + 1) + '" aria-label="Next page"' + (page >= pages ? ' disabled' : '') + '>›</button>';
}

function usersPaginationMarkup(page, pages, total) {
  if (pages <= 1) {
    return total ? '<span class="pagination-count">' + total + ' accounts</span>' : '';
  }
  const numbers = [...new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  let previous = 0;
  const links = numbers.map((n) => {
    const gap = n - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
    previous = n;
    return gap + '<button type="button" class="pagination-page' + (n === page ? ' is-active' : '') + '" data-users-page="' + n + '"' + (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
  }).join('');
  return '<button type="button" class="pagination-page" data-users-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>‹</button>' +
    links +
    '<button type="button" class="pagination-page" data-users-page="' + Math.min(pages, page + 1) + '" aria-label="Next page"' + (page >= pages ? ' disabled' : '') + '>›</button>' +
    '<span class="pagination-count">' + total + ' accounts</span>';
}

function paintUsersPagination(pagination) {
  const nav = document.getElementById('admin-users-pagination');
  if (!nav) return;
  const page = Number(pagination?.page) || 1;
  const pages = Number(pagination?.total_pages) || 1;
  const total = Number(pagination?.total) || 0;
  nav.innerHTML = usersPaginationMarkup(page, pages, total);
}

// ---------------------------------------------------------------- users list

/** Paint the users table. */
export async function renderAdminUsers() {
  const tbody = document.getElementById('admin-users-body');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5">Loading users…</td></tr>';

  const res = await api.get('users/list.php?page=' + usersPage + '&limit=' + USERS_PAGE_SIZE);
  const pagination = res.meta?.pagination || res.pagination || null;
  if (!res.success) {
    tbody.innerHTML = '<tr><td colspan="5">Could not load users.</td></tr>';
    paintUsersPagination(pagination);
    showToast(res.message || 'Failed to load users.', 'error');
    return;
  }

  const users = res.data || [];
  if (!users.length) {
    const totalPages = Number(pagination?.total_pages) || 1;
    if (usersPage > totalPages && totalPages >= 1) {
      usersPage = totalPages;
      return renderAdminUsers();
    }
    tbody.innerHTML = '<tr><td colspan="5">No accounts yet.</td></tr>';
    paintUsersPagination(pagination);
    return;
  }

  tbody.innerHTML = users.map((u) => '<tr>' +
    '<td>' + escapeHtml(u.full_name) + '</td>' +
    '<td>' + escapeHtml(u.email) + '</td>' +
    '<td>' + escapeHtml(ROLE_LABELS[u.role] || u.role) + '</td>' +
    '<td>' + escapeHtml(u.phone_number || 'Not provided') + '</td>' +
    '<td>' + escapeHtml((u.created_at || '').slice(0, 10)) + '</td>' +
    '</tr>').join('');

  paintUsersPagination(pagination);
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
  const params = new URLSearchParams({
    page: String(archivePage), limit: '25',
    q: document.getElementById('archive-search')?.value.trim() || '',
    table: document.getElementById('archive-type-filter')?.value || '',
    date_from: document.getElementById('archive-date-from')?.value || '',
    date_to: document.getElementById('archive-date-to')?.value || '',
  });
  const res = await api.get('archives/list.php?' + params.toString());
  if (requestId !== archiveRequest) return;
  if (!res.success) { showToast(res.message || 'Failed to load archive.', 'error'); return; }

  const entries = res.data || [];
  const pagination = document.getElementById('archive-pagination');
  const info = res.meta?.pagination;
  if (info) {
    archivePage = info.page;
    if (pagination) pagination.innerHTML = archivePagination(info.page, info.total_pages) + '<span class="pagination-count">' + info.total + ' records</span>';
  } else if (pagination) pagination.innerHTML = '';
  if (!entries.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">The archive is empty.</td></tr>';
    return;
  }

  tbody.innerHTML = entries.map((entry) => {
    const record = entry.record_data || {};
    let summary;
    if (entry.original_table === 'appointments') {
      summary = [record.appointment_date, record.time_slot, 'Patient ID ' + (record.patient_id ?? ''), record.status].filter(Boolean).join(' · ');
    } else if (entry.original_table === 'users') {
      summary = [record.full_name, record.email].filter(Boolean).join(' · ');
    } else if (entry.original_table === 'services') {
      summary = record.service_name || '';
    } else {
      summary = record.full_name || record.treatment_procedure || ('Record ID ' + entry.record_id);
    }
    return '<tr>' +
      '<td>' + escapeHtml(String(entry.original_table || '').replaceAll('_', ' ')) + '</td>' +
      '<td>' + escapeHtml(summary) + '</td>' +
      '<td>' + escapeHtml(entry.deleted_at || '') + '</td>' +
      '<td><div class="action-links"><button type="button" class="action-link action-link--green" data-archive-restore="' + Number(entry.id) + '">Restore</button>' +
      (entry.restore_only ? '' : '<button type="button" class="action-link action-link--red" data-archive-purge="' + Number(entry.id) + '">Delete permanently</button>') + '</div></td>' +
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

  document.getElementById('admin-users-pagination')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-users-page]');
    if (!button || button.disabled) return;
    const next = Number(button.getAttribute('data-users-page')) || 1;
    if (next === usersPage) return;
    usersPage = next;
    renderAdminUsers();
  });

  const archiveBody = document.getElementById('admin-archives-tbody');
  const search = document.getElementById('archive-search');
  const type = document.getElementById('archive-type-filter');
  const from = document.getElementById('archive-date-from');
  const to = document.getElementById('archive-date-to');
  let filterTimer;
  const applyFilters = () => { clearTimeout(filterTimer); archivePage = 1; filterTimer = setTimeout(renderArchives, 180); };
  [search, type, from, to].forEach((control) => control?.addEventListener(control === search ? 'input' : 'change', applyFilters));
  document.getElementById('archive-pagination')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-archive-page]');
    if (!button || button.disabled) return;
    archivePage = Number(button.dataset.archivePage) || 1;
    renderArchives();
  });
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
      showToast('Archived record permanently deleted.');
      await renderArchives();
    }
  });
}
