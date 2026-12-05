// scripts/modules/followups.js - Super Admin CRM follow-up / recall tasks.
import { api, showToast, openModal, escapeHtml } from '../portal-context.js?v=3';

const STATUS_LABEL = { open: 'Open', done: 'Done', cancelled: 'Cancelled' };
let statusFilter = 'open';

function statusBadge(status) {
  const cls = status === 'open' ? 'status-pending' : status === 'done' ? 'status-completed' : 'status-cancelled';
  return '<span class="status-tag ' + cls + '">' + escapeHtml(STATUS_LABEL[status] || status) + '</span>';
}

export async function renderFollowUps() {
  const tbody = document.getElementById('admin-followups-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6">Loading follow-ups…</td></tr>';

  const res = await api.get('followups.php?status=' + encodeURIComponent(statusFilter));
  if (!res.success) {
    tbody.innerHTML = '<tr><td colspan="6">' + escapeHtml(res.message || 'Could not load follow-ups.') + '</td></tr>';
    showToast(res.message || 'Could not load follow-ups.', 'error');
    return;
  }
  const rows = res.data || [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No ' +
      escapeHtml(statusFilter === 'open' ? 'open' : statusFilter) + ' follow-up tasks.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map((row) => {
    const due = row.due_date ? escapeHtml(row.due_date) : '—';
    const patient = escapeHtml(row.patient_name || '—');
    const appt = row.appointment_date
      ? escapeHtml(row.appointment_date + (row.time_slot ? ' · ' + row.time_slot : ''))
      : '—';
    const actions = row.status === 'open'
      ? '<button type="button" class="btn btn-sm btn-outline" data-followup-done="' + Number(row.id) + '">Mark done</button> '
        + '<button type="button" class="btn btn-sm btn-outline" data-followup-cancel="' + Number(row.id) + '">Cancel</button>'
      : '<button type="button" class="btn btn-sm btn-outline" data-followup-reopen="' + Number(row.id) + '">Reopen</button>';
    return '<tr>' +
      '<td>' + escapeHtml(row.title) + (row.notes ? '<div class="text-sub">' + escapeHtml(row.notes) + '</div>' : '') + '</td>' +
      '<td>' + patient + '</td>' +
      '<td>' + appt + '</td>' +
      '<td>' + due + '</td>' +
      '<td>' + statusBadge(row.status) + '</td>' +
      '<td>' + actions + '</td>' +
      '</tr>';
  }).join('');
}

async function patchTask(id, body, message) {
  const res = await api.patch('followups.php', { id, ...body });
  if (!res.success) {
    showToast(res.message || message || 'Update failed.', 'error');
    return false;
  }
  showToast(message || 'Updated.');
  await renderFollowUps();
  document.dispatchEvent(new CustomEvent('nav-badges-refresh'));
  return true;
}

export function openCreateFollowUpModal() {
  return openModal('New Follow-up Task',
    '<form id="form-followup">' +
    '<div class="form-group"><label for="m-fu-title">Title <span class="required-mark">*</span></label>' +
    '<input type="text" id="m-fu-title" maxlength="150" required placeholder="e.g. Post-extraction check-in"></div>' +
    '<div class="form-group"><label for="m-fu-patient">Patient ID (optional)</label>' +
    '<input type="number" id="m-fu-patient" min="1" placeholder="Leave blank if not linked"></div>' +
    '<div class="form-group"><label for="m-fu-due">Due date (optional)</label>' +
    '<input type="date" id="m-fu-due"></div>' +
    '<div class="form-group"><label for="m-fu-notes">Notes</label>' +
    '<textarea id="m-fu-notes" rows="3" maxlength="2000" placeholder="Call patient, send recall SMS…"></textarea></div>' +
    '</form>',
    [
      { text: 'Cancel', value: false, class: 'btn-outline' },
      {
        text: 'Create task',
        class: 'btn-primary',
        value: async () => {
          const title = document.getElementById('m-fu-title')?.value.trim() || '';
          if (!title) { showToast('Title is required.', 'error'); return false; }
          const patientRaw = document.getElementById('m-fu-patient')?.value;
          const due = document.getElementById('m-fu-due')?.value || '';
          const notes = document.getElementById('m-fu-notes')?.value || '';
          const payload = { title, notes: notes || null, due_date: due || null };
          if (patientRaw) payload.patient_id = Number(patientRaw);
          const res = await api.post('followups.php', payload);
          if (!res.success) { showToast(res.message || 'Could not create task.', 'error'); return false; }
          showToast('Follow-up task created.');
          await renderFollowUps();
          document.dispatchEvent(new CustomEvent('nav-badges-refresh'));
          return true;
        },
      },
    ]);
}

export function initFollowUps() {
  document.getElementById('btn-followup-create')?.addEventListener('click', openCreateFollowUpModal);
  document.getElementById('admin-followup-filter')?.addEventListener('change', async (e) => {
    statusFilter = e.target.value || 'open';
    await renderFollowUps();
  });
  document.getElementById('admin-followups-tbody')?.addEventListener('click', async (event) => {
    const done = event.target.closest('[data-followup-done]');
    const cancel = event.target.closest('[data-followup-cancel]');
    const reopen = event.target.closest('[data-followup-reopen]');
    if (done) await patchTask(Number(done.dataset.followupDone), { status: 'done' }, 'Marked done.');
    if (cancel) await patchTask(Number(cancel.dataset.followupCancel), { status: 'cancelled' }, 'Cancelled.');
    if (reopen) await patchTask(Number(reopen.dataset.followupReopen), { status: 'open' }, 'Reopened.');
  });
}
