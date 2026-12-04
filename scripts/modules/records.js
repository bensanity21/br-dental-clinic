// scripts/modules/records.js - the clinical "Dental Record" page.
//
// Extracted from portal.js. Everything it needs arrives through initRecords(),
// so it has no hidden dependency on the host file's module state:
//
//   initRecords({ role, dentistInfo })
//   await renderAdminRecords()   // called by the portal router

import { api, showToast, openModal, closeModal, escapeHtml } from '../portal-context.js?v=3';

let recordsHost = { role: '' };
let recordsPage = 1;

/** "14:05:00" -> "2:05 PM". Returns an em dash for unreadable values. */
export function formatRecordTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return '—';
  const hour = Number(match[1]);
  if (hour < 0 || hour > 23) return '—';
  return (hour % 12 || 12) + ':' + match[2] + ' ' + (hour < 12 ? 'AM' : 'PM');
}

export async function renderAdminRecords() {
  const res = await api.get('records/mine.php?page=' + recordsPage + '&limit=50');
  if (!res.success) { showToast('Failed to load records.', 'error'); return; }
  const records = res.data || [];
  const pagination = res.pagination || res.meta?.pagination || null;
  const tbody = document.getElementById('admin-records-tbody');

  if (tbody) {
    if (records.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">No clinical records.</td></tr>';
    } else {
      tbody.innerHTML = records.map((r) => (
        '<tr>' +
        '<td>' + escapeHtml(r.record_date || '') + '</td>' +
        '<td><strong>' + escapeHtml(r.patient_name || '') + '</strong></td>' +
        '<td class="record-time-cell">' + escapeHtml(formatRecordTime(r.record_time)) + '</td>' +
        '<td>' + escapeHtml(r.treatment_procedure || '') +
          (r.clinical_notes
            ? '<div class="record-notes-preview" title="' + escapeHtml(r.clinical_notes) + '">' + escapeHtml(r.clinical_notes) + '</div>'
            : '') +
        '</td>' +
        '<td class="record-contact-cell">' + escapeHtml(r.patient_contact || '—') + '</td>' +
        '<td>' + escapeHtml(r.dentist_name || '') + '</td>' +
        '<td class="record-actions-cell">' +
          (r.status === 'Completed'
            ? '<span class="record-completed" role="status" aria-label="Completed" title="Completed"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"></path></svg></span>'
            : '<button type="button" class="icon-action-button icon-action-success" data-record-action="complete" data-record-id="' + Number(r.id) + '" aria-label="Mark record complete" title="Mark complete"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"></path></svg></button>') +
          '<button type="button" class="icon-action-button icon-action-danger" data-record-action="archive" data-record-id="' + Number(r.id) + '" aria-label="Archive dental record" title="Move to archive"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path></svg></button>' +
        '</td>' +
        '</tr>'
      )).join('');
    }
  }

  renderRecordsPagination(document.getElementById('admin-records-pagination'), pagination);
}

/** Pager painter for the records table (server-side paging). */
export function renderRecordsPagination(nav, pagination) {
  if (!nav) return;
  if (!pagination || !pagination.total_pages || pagination.total_pages <= 1) { nav.innerHTML = ''; return; }
  const current = Number(pagination.page) || 1;
  const pages = Number(pagination.total_pages) || 1;
  const total = Number(pagination.total) || 0;
  const numbers = [...new Set([1, pages, current - 1, current, current + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  let previous = 0;
  const items = numbers.map((n) => {
    const gap = n - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
    previous = n;
    return gap + '<button type="button" class="pagination-page' + (n === current ? ' is-active' : '') + '" data-page="' + n + '"' + (n === current ? ' aria-current="page"' : '') + '>' + n + '</button>';
  }).join('');
  nav.innerHTML =
    '<button type="button" class="pagination-page" data-page="' + Math.max(1, current - 1) + '" aria-label="Previous page"' + (current <= 1 ? ' disabled' : '') + '>‹</button>' +
    items +
    '<button type="button" class="pagination-page" data-page="' + Math.min(pages, current + 1) + '" aria-label="Next page"' + (current >= pages ? ' disabled' : '') + '>›</button>' +
    '<span class="pagination-count">' + total + ' records</span>';
  nav.onclick = (event) => {
    const btn = event.target.closest('[data-page]');
    if (!btn || btn.disabled) return;
    const next = Number(btn.getAttribute('data-page'));
    if (next && next !== current) { recordsPage = next; renderAdminRecords(); }
  };
}

/** "Add Clinical Record" dialog, wired by initRecords(). */
export async function openRecordForm() {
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
  const dentists = allDentists;
  if (!services.length || !dentists.length) {
    showToast(!services.length ? 'Add a service before creating a clinical record.' : 'Add an attending doctor before creating a clinical record.', 'error');
    return;
  }
  const serviceOptions = services.map((service) => '<option value="' + Number(service.id) + '">' + escapeHtml(service.service_name) + '</option>').join('');
  const dentistOptions = dentists.map((dentist) => '<option value="' + Number(dentist.id) + '">' + escapeHtml(dentist.full_name) + (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') + '</option>').join('');
  const now = new Date();
  const localToday = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const modalResult = openModal('Add Clinical Record',
    '<form id="form-add-record">' +
    '<div class="form-group"><label for="m-rec-patient-name">Patient Name <span class="required-mark">*</span></label><input type="text" id="m-rec-patient-name" maxlength="255" autocomplete="name" required placeholder="Enter patient name"></div>' +
    '<div class="form-group"><label for="m-rec-contact">Contact Number <span class="required-mark">*</span></label><input type="tel" id="m-rec-contact" maxlength="40" autocomplete="tel" required placeholder="Patient contact number"></div>' +
    '<div class="form-group"><label for="m-rec-service">Service <span class="required-mark">*</span></label><select id="m-rec-service" required><option value="">-- Choose a Service --</option>' + serviceOptions + '</select></div>' +
    '<div class="form-group"><label for="m-rec-dentist">Attending Doctor <span class="required-mark">*</span></label><select id="m-rec-dentist" required><option value="">-- Choose a Doctor --</option>' + dentistOptions + '</select></div>' +
    '<div class="grid-2col"><div class="form-group"><label for="m-rec-date">Date <span class="required-mark">*</span></label><input type="date" id="m-rec-date" value="' + localToday + '" required></div>' +
    '<div class="form-group"><label for="m-rec-time">Time <span class="required-mark">*</span></label><input type="time" id="m-rec-time" required></div></div>' +
    '<div class="form-group"><label for="m-rec-notes">Clinical notes</label><textarea id="m-rec-notes" rows="3" maxlength="5000" placeholder="Optional findings, treatment details, or follow-up instructions"></textarea><span class="field-hint">Stored encrypted. Visible to treating staff and the linked patient.</span></div>' +
    '</form>',
    [{ text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Save Record', class: 'btn-primary', value: true }]);
  const recordForm = document.getElementById('form-add-record');
  const saveRecordButton = document.querySelector('#modal-footer .btn-primary');
  saveRecordButton?.addEventListener('click', (event) => {
    if (!recordForm.reportValidity()) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  const confirmed = await modalResult;
  if (!confirmed) return;
  const patientName = document.getElementById('m-rec-patient-name').value.trim();
  const contact = document.getElementById('m-rec-contact').value.trim();
  const serviceId = document.getElementById('m-rec-service').value;
  const dentistId = document.getElementById('m-rec-dentist').value;
  const date = document.getElementById('m-rec-date').value;
  const time = document.getElementById('m-rec-time').value;
  const notes = (document.getElementById('m-rec-notes')?.value || '').trim();
  if (!patientName || !contact || !serviceId || !dentistId || !date || !time) { showToast('Please complete the patient name, contact number, service, doctor, date, and time fields.', 'error'); return; }
  const res = await api.post('records/add.php', {
    patient_name: patientName,
    dentist_id: parseInt(dentistId),
    service_id: parseInt(serviceId),
    patient_contact: contact,
    record_date: date,
    record_time: time,
    clinical_notes: notes,
  });
  if (res.success) { showToast('Clinical record added.'); closeModal(); recordsPage = 1; await renderAdminRecords(); }
  else { showToast(res.message || 'Failed to add record.', 'error'); }
}

/** Wire the page up once the shell has rendered. */
export function initRecords(context) {
  recordsHost = { role: context.role || '' };
  const addButton = document.getElementById('btn-modal-record');
  if (addButton) addButton.addEventListener('click', openRecordForm);
}
