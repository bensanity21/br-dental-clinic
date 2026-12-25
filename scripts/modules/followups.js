// scripts/modules/followups.js - Super Admin CRM follow-up / recall tasks.
import { setRowsLoading } from '../loading.js?v=3';
import { api, showToast, openModal, escapeHtml } from '../portal-context.js?v=9';
import { statusBadge as sharedStatusBadge } from '../status-badge.js?v=1';
import { createPager } from '../pagination.js?v=1';
import { formatClinicDate, formatClinicDateTime } from '../date-format.js?v=1';

const STATUS_LABEL = { open: 'Open', done: 'Done', cancelled: 'Cancelled' };
let statusFilter = 'open';
let focusTaskId = 0; // follow-up task to open from a notification
let focusVisitId = 0; // follow-up checkup to open from a notification
const tasksPager = createPager({
  bottom: 'followups-bottom-pagination', top: 'followups-top-pagination',
  noun: 'tasks', label: 'Follow-up task pages', onChange: () => renderFollowUpTasks(),
});
const checkupsPager = createPager({
  bottom: 'scheduled-followups-bottom-pagination', top: 'scheduled-followups-top-pagination',
  noun: 'checkups', label: 'Scheduled follow-up pages', onChange: () => renderScheduledFollowUps(),
});

function statusBadge(status) {
  return sharedStatusBadge(STATUS_LABEL[status] || status);
}

async function renderFollowUpTasks() {
  const tbody = document.getElementById('admin-followups-tbody');
  if (!tbody) return;
  const rowsLoaded = setRowsLoading(tbody, 7, 'Loading follow-ups…');

  const params = new URLSearchParams({ status: statusFilter, ...tasksPager.params() });
  const q = document.getElementById('followup-search')?.value.trim() || '';
  const from = document.getElementById('followup-date-from')?.value || '';
  const to = document.getElementById('followup-date-to')?.value || '';
  if (q) params.set('q', q);
  if (from) params.set('date_from', from);
  if (to) params.set('date_to', to);
  if (focusTaskId) params.set('focus_id', String(focusTaskId));
  focusTaskId = 0;
  const filtered = Boolean(q || from || to);
  const res = await api.get('followups.php?' + params.toString());
  rowsLoaded();
  if (!res.success) {
    tbody.innerHTML = '<tr><td colspan="7">' + escapeHtml(res.message || 'Could not load follow-ups.') + '</td></tr>';
    tasksPager.update(null);
    showToast(res.message || 'Could not load follow-ups.', 'error');
    return;
  }
  const rows = res.data || [];
  const pagination = res.meta?.pagination || res.pagination || null;
  if (tasksPager.update(pagination, rows.length)) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">' + (filtered
      ? 'No follow-up tasks match these filters.'
      : 'No ' + escapeHtml(statusFilter || '') + (statusFilter ? ' ' : '') + 'follow-up tasks.') + '</td></tr>';
    return;
  }
  const rowBase = tasksPager.offset();
  tbody.innerHTML = rows.map((row, index) => {
    const due = row.due_date ? escapeHtml(formatClinicDate(row.due_date)) : '—';
    const patient = row.patient_id
      ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(row.patient_id) + '">' + escapeHtml(row.patient_name || '—') + '</button>'
      : escapeHtml(row.patient_name || '—');
    const appt = row.appointment_date
      ? escapeHtml(formatClinicDateTime(row.appointment_date, row.time_slot || ''))
      : '—';
    const actions = '<div class="action-links">' + (row.status === 'open'
      ? '<button type="button" class="action-link action-link--green" data-followup-done="' + Number(row.id) + '">Mark done</button>'
        + '<button type="button" class="action-link action-link--red" data-followup-cancel="' + Number(row.id) + '">Cancel</button>'
      : '<button type="button" class="action-link action-link--gray" data-followup-reopen="' + Number(row.id) + '">Reopen</button>') + '</div>';
    return '<tr data-focus-key="followup-' + Number(row.id) + '">' +
      '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
      '<td>' + escapeHtml(row.title) + (row.notes ? '<div class="text-sub">' + escapeHtml(row.notes) + '</div>' : '') + '</td>' +
      '<td>' + patient + '</td>' +
      '<td>' + appt + '</td>' +
      '<td>' + due + '</td>' +
      '<td>' + statusBadge(row.status) + '</td>' +
      '<td>' + actions + '</td>' +
      '</tr>';
  }).join('');
}

function deliveryLabel(status) {
  const labels = { sent: 'Sent', 'not-configured': 'SMTP not configured', failed: 'Not delivered', skipped: 'Not sent', pending: 'Pending' };
  return sharedStatusBadge(labels[status] || 'Not tracked');
}

function appointmentBadge(status) {
  return sharedStatusBadge(String(status || 'Pending'));
}

async function renderScheduledFollowUps() {
  const tbody = document.getElementById('admin-followup-appointments-tbody');
  if (!tbody) return;
  const query = new URLSearchParams({ followups: '1', ...checkupsPager.params() });
  if (focusVisitId) query.set('focus_id', String(focusVisitId));
  focusVisitId = 0;
  const res = await api.get('appointments/mine.php?' + query.toString());
  if (!res.success) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">Scheduled checkups could not be loaded.</td></tr>';
    checkupsPager.update(null);
    return;
  }
  const rows = res.data || [];
  if (checkupsPager.update(res.meta?.pagination || res.pagination, rows.length)) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No follow-up checkups have been scheduled.</td></tr>';
    return;
  }
  const rowBase = checkupsPager.offset();
  tbody.innerHTML = rows.map((appointment, index) => '<tr data-focus-key="appointment-' + Number(appointment.id) + '">' +
    '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
    '<td>' + (appointment.patient_id
      ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(appointment.patient_id) + '">' + escapeHtml(appointment.patient_name || '—') + '</button>'
      : escapeHtml(appointment.patient_name || '—')) + '</td>' +
    '<td>' + escapeHtml(formatClinicDateTime(appointment.appointment_date, appointment.time_slot)) + '</td>' +
    '<td>' + escapeHtml(appointment.service_name || '—') + (appointment.visit_type ? '<div class="text-sub">' + escapeHtml(appointment.visit_type) + '</div>' : '') + '</td>' +
    '<td>' + escapeHtml(appointment.dentist_name || '—') + '</td>' +
    '<td>' + appointmentBadge(appointment.status) + '</td>' +
    '<td>' + deliveryLabel(appointment.followup_email_status) + '</td>' +
    '</tr>').join('');
}

/** Load the page holding a follow-up task or checkup (notification click). */
export async function focusFollowUp(kind, id) {
  if (kind === 'followup') {
    // Show every status and clear the filters so the task is always listed.
    statusFilter = '';
    const filter = document.getElementById('admin-followup-filter');
    if (filter) filter.value = '';
    ['followup-search', 'followup-date-from', 'followup-date-to'].forEach((fieldId) => {
      const field = document.getElementById(fieldId);
      if (field) field.value = '';
    });
    tasksPager.reset();
    focusTaskId = Number(id) || 0;
    await renderFollowUpTasks();
  } else {
    checkupsPager.reset();
    focusVisitId = Number(id) || 0;
    await renderScheduledFollowUps();
  }
}

export async function renderFollowUps() {
  await Promise.all([renderFollowUpTasks(), renderScheduledFollowUps()]);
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

function openCreateFollowUpTaskModal() {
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
          renderFollowUps();
          document.dispatchEvent(new CustomEvent('nav-badges-refresh'));
          return true;
        },
      },
    ]);
}

function newRequestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  bytes[12] = '4'; bytes[16] = ((parseInt(bytes[16], 16) & 3) | 8).toString(16);
  const hex = bytes.join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

function localTomorrow() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

export async function openCreateFollowUpModal() {
  const [patientsRes, servicesRes, dentistsRes, appointmentsRes, recordsRes] = await Promise.all([
    api.get('patients/list.php'), api.get('services/list.php'), api.get('dentists/list.php'),
    api.get('appointments/mine.php'), api.get('records/mine.php?page=1&limit=200'),
  ]);
  if (!patientsRes.success || !servicesRes.success || !dentistsRes.success || !appointmentsRes.success || !recordsRes.success) {
    const failedSources = [
      ['patients', patientsRes],
      ['services', servicesRes],
      ['doctors', dentistsRes],
      ['appointments', appointmentsRes],
      ['clinical records', recordsRes],
    ].filter(([, response]) => !response.success);
    const detail = failedSources.map(([label, response]) =>
      label + ': ' + (response.message || 'request failed')
    ).join('; ');
    showToast('Follow-up scheduling data could not be loaded. ' + detail, 'error');
    return;
  }
  const patients = patientsRes.data || [];
  const services = servicesRes.data || [];
  const dentists = (dentistsRes.data || []).filter((dentist) => dentist.is_bookable !== false);
  const appointments = appointmentsRes.data || [];
  const records = recordsRes.data || [];
  const option = (value, label) => '<option value="' + escapeHtml(value) + '">' + escapeHtml(label) + '</option>';
  const patientOptions = '<option value="">Choose patient</option>' + patients.map((p) => option(p.id, p.full_name + ' · #' + p.id)).join('');
  const serviceOptions = '<option value="">Choose treatment</option>' + services.map((s) => option(s.id, s.service_name)).join('');
  const dentistOptions = '<option value="">Choose dentist</option>' + dentists.map((d) => option(d.id, d.full_name)).join('');
  const form = '<form id="followup-appointment-form" class="followup-appointment-form">' +
    '<div class="form-group"><label for="m-fu-patient">Patient <span class="req">*</span></label><select id="m-fu-patient" required>' + patientOptions + '</select></div>' +
    '<div class="followup-link-grid">' +
      '<div class="form-group"><label for="m-fu-source-appointment">Related appointment (optional)</label><select id="m-fu-source-appointment"><option value="">No linked appointment</option></select></div>' +
      '<div class="form-group"><label for="m-fu-source-record">Related clinical record (optional)</label><select id="m-fu-source-record"><option value="">No linked record</option></select></div>' +
    '</div>' +
    '<div class="form-group"><label for="m-fu-service">Treatment / service <span class="req">*</span></label><select id="m-fu-service" required>' + serviceOptions + '</select></div>' +
    '<div class="followup-schedule-grid">' +
      '<div class="form-group"><label for="m-fu-dentist">Dentist <span class="req">*</span></label><select id="m-fu-dentist" required>' + dentistOptions + '</select></div>' +
      '<div class="form-group"><label for="m-fu-date">Follow-up date <span class="req">*</span></label><input type="date" id="m-fu-date" min="' + localTomorrow() + '" value="' + localTomorrow() + '" required></div>' +
      '<div class="form-group"><label for="m-fu-time">Available time <span class="req">*</span></label><select id="m-fu-time" required disabled><option value="">Choose dentist, treatment, and date</option></select></div>' +
      '<div class="form-group"><label for="m-fu-visit-type">Visit type <span class="req">*</span></label><input type="text" id="m-fu-visit-type" maxlength="80" required placeholder="e.g. Orthodontic adjustment"></div>' +
    '</div>' +
    '<div class="form-group"><label for="m-fu-notes">Clinical notes / instructions <span class="text-sub">(optional)</span></label><textarea id="m-fu-notes" rows="3" maxlength="10000" placeholder="Relevant instructions for the next visit"></textarea></div>' +
    '<fieldset class="followup-repeat"><legend>Recurring checkups</legend><div class="followup-schedule-grid">' +
      '<div class="form-group"><label for="m-fu-count">Number of visits</label><select id="m-fu-count">' + Array.from({ length: 12 }, (_, i) => option(i + 1, String(i + 1) + (i === 0 ? ' visit' : ' visits'))).join('') + '</select></div>' +
      '<div class="form-group"><label for="m-fu-interval">Repeat every (weeks)</label><input type="number" id="m-fu-interval" min="1" max="52" value="4"></div>' +
    '</div><p class="field-hint">All recurring appointments use the selected dentist, service, and time. Availability is checked for every date.</p></fieldset>' +
    '<label class="followup-reminder"><input type="checkbox" id="m-fu-reminder" checked> Email the patient after each visit is scheduled</label>' +
    '</form>';
  const modal = openModal('Schedule Follow-Up Checkup', form, [
    { text: 'Cancel', class: 'btn-outline', value: false },
    { text: 'Schedule checkup', class: 'btn-primary', value: async () => {
      const patientId = Number(document.getElementById('m-fu-patient')?.value);
      const serviceId = Number(document.getElementById('m-fu-service')?.value);
      const dentistId = Number(document.getElementById('m-fu-dentist')?.value);
      const date = document.getElementById('m-fu-date')?.value || '';
      const timeSlot = document.getElementById('m-fu-time')?.value || '';
      const payload = {
        patient_id: patientId, service_id: serviceId, dentist_id: dentistId,
        appointment_date: date, time_slot: timeSlot,
        visit_type: document.getElementById('m-fu-visit-type')?.value.trim() || '',
        notes: document.getElementById('m-fu-notes')?.value || '',
        source_appointment_id: document.getElementById('m-fu-source-appointment')?.value || null,
        source_record_id: document.getElementById('m-fu-source-record')?.value || null,
        recurrence_count: Number(document.getElementById('m-fu-count')?.value || 1),
        interval_weeks: Number(document.getElementById('m-fu-interval')?.value || 4),
        send_reminder: Boolean(document.getElementById('m-fu-reminder')?.checked),
      };
      const formNode = document.getElementById('followup-appointment-form');
      if (!formNode?.reportValidity()) return false;
      const fingerprint = JSON.stringify(payload);
      const keyName = 'br-clinic-followup-request';
      let requestKey = '';
      try {
        const saved = JSON.parse(sessionStorage.getItem(keyName) || 'null');
        requestKey = saved?.fingerprint === fingerprint ? saved.key : '';
        if (!requestKey) { requestKey = newRequestKey(); sessionStorage.setItem(keyName, JSON.stringify({ fingerprint, key: requestKey })); }
      } catch { requestKey = newRequestKey(); }
      const response = await api.post('followups/appointment.php', { ...payload, request_key: requestKey });
      if (!response.success) { showToast(response.message || 'Could not schedule this checkup.', 'error'); return false; }
      try { sessionStorage.removeItem(keyName); } catch { /* session storage may be unavailable */ }
      const saved = response.data?.appointments || [];
      const queued = saved.filter((item) => item.email_status === 'queued').length;
      const failures = saved.filter((item) => ['failed', 'not-configured'].includes(item.email_status)).length;
      const message = !payload.send_reminder
        ? 'Follow-up checkup scheduled without email reminders.'
        : failures
          ? 'Checkup saved. ' + failures + ' email(s) could not be sent because email is not set up.'
          : 'Follow-up checkup scheduled.' + (queued ? ' Sending ' + queued + ' email(s); the result appears in the follow-ups list.' : '');
      showToast(message, failures ? 'error' : 'success');
      renderFollowUps();
      document.dispatchEvent(new CustomEvent('nav-badges-refresh'));
      return true;
    } },
  ]);

  const patient = document.getElementById('m-fu-patient');
  const sourceAppointment = document.getElementById('m-fu-source-appointment');
  const sourceRecord = document.getElementById('m-fu-source-record');
  const service = document.getElementById('m-fu-service');
  const dentist = document.getElementById('m-fu-dentist');
  const date = document.getElementById('m-fu-date');
  const time = document.getElementById('m-fu-time');
  function updatePatientLinks() {
    const patientId = Number(patient?.value || 0);
    const previousAppointment = sourceAppointment?.value || '';
    const previousRecord = sourceRecord?.value || '';
    if (sourceAppointment) sourceAppointment.innerHTML = '<option value="">No linked appointment</option>' + appointments
      .filter((a) => Number(a.patient_id) === patientId && a.status !== 'Cancelled')
      .map((a) => option(a.id, formatClinicDateTime(a.appointment_date) + ' · ' + a.service_name + ' · #' + a.id)).join('');
    if (sourceRecord) sourceRecord.innerHTML = '<option value="">No linked record</option>' + records
      .filter((r) => Number(r.patient_id) === patientId)
      .map((r) => option(r.id, formatClinicDate(r.record_date) + ' · ' + (r.treatment_procedure || 'Clinical visit') + ' · #' + r.id)).join('');
    if (sourceAppointment?.querySelector('option[value="' + CSS.escape(previousAppointment) + '"]')) sourceAppointment.value = previousAppointment;
    if (sourceRecord?.querySelector('option[value="' + CSS.escape(previousRecord) + '"]')) sourceRecord.value = previousRecord;
  }
  async function updateAvailableTimes() {
    if (!time) return;
    const dentistId = dentist?.value;
    const serviceId = service?.value;
    const dateValue = date?.value;
    if (!dentistId || !serviceId || !dateValue) {
      time.innerHTML = '<option value="">Choose dentist, treatment, and date</option>';
      time.disabled = true;
      return;
    }
    time.innerHTML = '<option value="">Checking availability…</option>';
    time.disabled = true;
    const params = new URLSearchParams({ dentist_id: dentistId, service_id: serviceId, date: dateValue });
    const result = await api.get('appointments/slots.php?' + params.toString());
    if (!result.success) {
      time.innerHTML = '<option value="">Availability could not be loaded</option>';
      return;
    }
    const available = (result.data?.slots || []).filter((slot) => slot.available);
    time.innerHTML = '<option value="">Choose available time</option>' + available.map((slot) => option(slot.time, slot.time)).join('');
    time.disabled = available.length === 0;
    if (!available.length) time.innerHTML = '<option value="">No times available</option>';
  }
  patient?.addEventListener('change', updatePatientLinks);
  sourceAppointment?.addEventListener('change', () => {
    const selected = appointments.find((a) => Number(a.id) === Number(sourceAppointment.value));
    if (selected && service?.querySelector('option[value="' + selected.service_id + '"]')) service.value = String(selected.service_id);
    if (sourceRecord) sourceRecord.value = '';
    updateAvailableTimes();
  });
  sourceRecord?.addEventListener('change', () => { if (sourceRecord.value && sourceAppointment) sourceAppointment.value = ''; });
  [service, dentist, date].forEach((control) => control?.addEventListener('change', updateAvailableTimes));
  updatePatientLinks();
  await updateAvailableTimes();
  return modal;
}

export function initFollowUps() {
  document.getElementById('btn-followup-create')?.addEventListener('click', openCreateFollowUpModal);
  document.getElementById('btn-followup-task-create')?.addEventListener('click', openCreateFollowUpTaskModal);
  document.getElementById('admin-followup-filter')?.addEventListener('change', async (e) => {
    statusFilter = e.target.value;
    tasksPager.reset();
    await renderFollowUpTasks();
  });
  let followupFilterTimer;
  const applyFollowupFilters = () => {
    clearTimeout(followupFilterTimer);
    followupFilterTimer = setTimeout(renderFollowUpTasks, 180);
  };
  document.getElementById('followup-search')?.addEventListener('input', () => { tasksPager.reset(); applyFollowupFilters(); });
  ['followup-date-from', 'followup-date-to'].forEach((id) =>
    document.getElementById(id)?.addEventListener('change', () => { tasksPager.reset(); applyFollowupFilters(); }));
  document.getElementById('admin-followups-tbody')?.addEventListener('click', async (event) => {
    const done = event.target.closest('[data-followup-done]');
    const cancel = event.target.closest('[data-followup-cancel]');
    const reopen = event.target.closest('[data-followup-reopen]');
    if (done) await patchTask(Number(done.dataset.followupDone), { status: 'done' }, 'Marked done.');
    if (cancel) await patchTask(Number(cancel.dataset.followupCancel), { status: 'cancelled' }, 'Cancelled.');
    if (reopen) await patchTask(Number(reopen.dataset.followupReopen), { status: 'open' }, 'Reopened.');
  });
}
