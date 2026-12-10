// scripts/modules/records.js - the clinical "Dental Record" page.
//
// Structured EHR form: patient A-Z dropdown + odontogram + SOAP fields.
//   initRecords({ role, showPatientProfile })
//   await renderAdminRecords()

import { api, showToast, openModal, closeModal, confirmModal, escapeHtml } from '../portal-context.js?v=6';
import { setButtonLoading, setRegionLoading } from '../loading.js?v=1';
import { showClinicalRecordDetails } from './record-view.js?v=1';
import { statusBadge } from '../status-badge.js?v=1';

let recordsHost = { role: '', showPatientProfile: null };
let recordsPage = 1;

// FDI notation: permanent teeth 11-48 (quadrants 1-4).
const FDI_TEETH = [
  18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28,
  48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38,
];
const SURFACES = ['M', 'O', 'D', 'B', 'L', 'I'];

/** "14:05:00" -> "2:05 PM". Returns an em dash for unreadable values. */
export function formatRecordTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return '—';
  const hour = Number(match[1]);
  if (hour < 0 || hour > 23) return '—';
  return (hour % 12 || 12) + ':' + match[2] + ' ' + (hour < 12 ? 'AM' : 'PM');
}

function toothGridHtml() {
  return '<div class="tooth-grid" id="m-rec-tooth-grid" role="group" aria-label="Teeth treated (FDI)">' +
    '<button type="button" class="tooth-chip tooth-chip--full" data-tooth="FULL_MOUTH" aria-pressed="false">Full Mouth</button>' +
    FDI_TEETH.map((n) =>
      '<button type="button" class="tooth-chip" data-tooth="' + n + '" aria-pressed="false">#' + n + '</button>'
    ).join('') +
    '</div>';
}

function surfaceChipsHtml() {
  return '<div class="surface-chips" id="m-rec-surface-chips" role="group" aria-label="Tooth surfaces">' +
    SURFACES.map((s) =>
      '<button type="button" class="surface-chip" data-surface="' + s + '" aria-pressed="false">' + s + '</button>'
    ).join('') +
    '</div>';
}

function wireOdontogram() {
  const grid = document.getElementById('m-rec-tooth-grid');
  const surfaces = document.getElementById('m-rec-surface-chips');
  const fullBtn = grid?.querySelector('[data-tooth="FULL_MOUTH"]');

  grid?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-tooth]');
    if (!chip) return;
    const tooth = chip.getAttribute('data-tooth');
    if (tooth === 'FULL_MOUTH') {
      const selecting = !chip.classList.contains('is-selected');
      grid.querySelectorAll('.tooth-chip').forEach((c) => {
        c.classList.toggle('is-selected', selecting && c === chip);
        c.setAttribute('aria-pressed', String(selecting && c === chip));
      });
    } else {
      fullBtn?.classList.remove('is-selected');
      fullBtn?.setAttribute('aria-pressed', 'false');
      chip.classList.toggle('is-selected');
      chip.setAttribute('aria-pressed', String(chip.classList.contains('is-selected')));
    }
  });

  surfaces?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-surface]');
    if (!chip) return;
    chip.classList.toggle('is-selected');
    chip.setAttribute('aria-pressed', String(chip.classList.contains('is-selected')));
  });
}

function selectedTeeth() {
  const grid = document.getElementById('m-rec-tooth-grid');
  if (!grid) return '';
  const full = grid.querySelector('[data-tooth="FULL_MOUTH"].is-selected');
  if (full) return 'FULL_MOUTH';
  return Array.from(grid.querySelectorAll('.tooth-chip.is-selected[data-tooth]'))
    .map((c) => c.getAttribute('data-tooth'))
    .join(',');
}

function selectedSurfaces() {
  const box = document.getElementById('m-rec-surface-chips');
  if (!box) return '';
  return Array.from(box.querySelectorAll('.surface-chip.is-selected'))
    .map((c) => c.getAttribute('data-surface'))
    .join(',');
}

function createRecordRequestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const value = hex.join('');
  return value.slice(0, 8) + '-' + value.slice(8, 12) + '-' + value.slice(12, 16) + '-' + value.slice(16, 20) + '-' + value.slice(20);
}

let recordsFocusId = 0;

function recordsFilterQuery() {
  const params = new URLSearchParams({ page: String(recordsPage), limit: '50' });
  if (recordsFocusId) params.set('focus_id', String(recordsFocusId));
  const q = document.getElementById('records-search')?.value.trim() || '';
  const status = document.getElementById('records-type-filter')?.value || '';
  const from = document.getElementById('records-date-from')?.value || '';
  const to = document.getElementById('records-date-to')?.value || '';
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (from) params.set('date_from', from);
  if (to) params.set('date_to', to);
  return params.toString();
}

function recordsFiltersActive() {
  return ['records-search', 'records-type-filter', 'records-date-from', 'records-date-to']
    .some((id) => Boolean(document.getElementById(id)?.value.trim()));
}

/** Open the page holding one clinical record (from a notification). */
export async function focusAdminRecord(id) {
  ['records-search', 'records-type-filter', 'records-date-from', 'records-date-to'].forEach((fieldId) => {
    const field = document.getElementById(fieldId);
    if (field) field.value = '';
  });
  recordsPage = 1;
  recordsFocusId = Number(id) || 0;
  await renderAdminRecords();
}

export async function renderAdminRecords() {
  const res = await api.get('records/mine.php?' + recordsFilterQuery());
  recordsFocusId = 0;
  if (!res.success) { showToast(res.message || 'Failed to load records.', 'error'); return; }
  const focus = res.focus || res.meta?.focus;
  if (focus?.found) recordsPage = Number(focus.page) || 1;
  const records = res.data || [];
  const pagination = res.pagination || res.meta?.pagination || null;
  const tbody = document.getElementById('admin-records-tbody');

  if (tbody) {
    if (records.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">' + (recordsFiltersActive() ? 'No clinical records match these filters.' : 'No clinical records.') + '</td></tr>';
    } else {
      tbody.innerHTML = records.map((r) => {
        const patientCell = r.patient_id
          ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(r.patient_id) + '">' +
              '<strong>' + escapeHtml(r.patient_name || '') + '</strong></button>' +
              '<div class="text-sub">' + (r.patient_code ? escapeHtml(r.patient_code) : '#' + Number(r.patient_id)) + '</div>'
          : '<strong>' + escapeHtml(r.patient_name || '') + '</strong>';
        const teeth = r.teeth_treated
          ? '<div class="text-sub">Teeth: ' + escapeHtml(r.teeth_treated === 'FULL_MOUTH' ? 'Full mouth' : r.teeth_treated) +
            (r.tooth_surfaces ? ' · ' + escapeHtml(r.tooth_surfaces) : '') + '</div>'
          : '';
        const dx = r.diagnosis || r.chief_complaint
          ? '<div class="text-sub">' + escapeHtml([r.diagnosis, r.chief_complaint].filter(Boolean).join(' · ')) + '</div>'
          : '';
        return '<tr data-focus-key="record-' + Number(r.id) + '">' +
        '<td>' + escapeHtml(r.record_date || '') + '</td>' +
        '<td>' + patientCell + '</td>' +
        '<td class="record-time-cell">' + escapeHtml(formatRecordTime(r.record_time)) + '</td>' +
        '<td>' + escapeHtml(r.treatment_procedure || '') + dx + teeth +
          (r.clinical_notes
            ? '<div class="record-notes-preview" title="' + escapeHtml(r.clinical_notes) + '">' + escapeHtml(r.clinical_notes) + '</div>'
            : '') +
          (r.follow_up_date ? '<div class="text-sub">Follow-up: ' + escapeHtml(r.follow_up_date) + '</div>' : '') +
        '</td>' +
        '<td class="record-contact-cell">' + escapeHtml(r.patient_contact || '—') + '</td>' +
        '<td>' + escapeHtml(r.dentist_name || '') + '</td>' +
        '<td class="record-actions-cell"><div class="action-links">' +
          (r.status === 'Completed' ? statusBadge('Completed') : '') +
          '<button type="button" class="action-link action-link--gray" data-record-action="details" data-record-id="' + Number(r.id) + '">Details</button>' +
          '<button type="button" class="action-link action-link--gray" data-record-action="images" data-record-id="' + Number(r.id) + '">Images (' + Number(r.image_count || 0) + ')</button>' +
          (r.status === 'Completed'
            ? ''
            : '<button type="button" class="action-link action-link--green" data-record-action="complete" data-record-id="' + Number(r.id) + '" aria-label="Mark record #' + Number(r.id) + ' complete">Mark complete</button>') +
          '<button type="button" class="action-link action-link--red" data-record-action="archive" data-record-id="' + Number(r.id) + '" aria-label="Delete dental record (moves to archive)">Delete</button>' +
        '</div></td>' +
        '</tr>';
      }).join('');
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

const NOTE_TEMPLATES = [
  { label: 'Post-op care', text: 'Post-op: Avoid hard/chewy foods for 24h. Rinse with warm salt water if swelling. Return if pain persists.' },
  { label: 'Recall 6 months', text: 'Recall recommended in 6 months for routine check-up and cleaning.' },
  { label: 'Monitoring', text: 'Monitor site at next visit. Patient advised to contact clinic if symptoms worsen.' },
];

/** "Add Clinical Record" dialog — structured dental EHR workflow. */
export async function openRecordForm() {
  const [servicesRes, dentistsRes, patientsRes] = await Promise.all([
    api.get('services/list.php'),
    api.get('dentists/list.php'),
    api.get('patients/list.php'),
  ]);
  if (!servicesRes.success || !dentistsRes.success || !patientsRes.success) {
    const failedSources = [
      ['services', servicesRes],
      ['doctors', dentistsRes],
      ['patients', patientsRes],
    ].filter(([, response]) => !response.success);
    const detail = failedSources.map(([label, response]) =>
      label + ': ' + (response.message || 'request failed')
    ).join('; ');
    showToast('Could not load ' + detail + '.', 'error');
    return;
  }
  const services = servicesRes.data || [];
  const dentists = dentistsRes.data || [];
  const patients = patientsRes.data || [];
  if (!services.length || !dentists.length) {
    showToast(!services.length ? 'Add a service before creating a clinical record.' : 'Add an attending doctor before creating a clinical record.', 'error');
    return;
  }

  const patientOptions = patients.length
    ? patients.map((p) => '<option value="' + Number(p.id) + '"' +
        ' data-phone="' + escapeHtml(p.phone_number || '') + '"' +
        ' data-age="' + escapeHtml(p.age ?? '') + '"' +
        ' data-alert="' + escapeHtml(p.medical_alert || '') + '">' +
        escapeHtml(p.full_name) + (p.email ? ' — ' + escapeHtml(p.email) : '') +
      '</option>').join('')
    : '<option value="">No registered patients yet</option>';

  const serviceOptions = services.map((service) =>
    '<option value="' + Number(service.id) + '" data-duration="' + Number(service.duration_minutes || 60) + '">' +
      escapeHtml(service.service_name) + '</option>').join('');
  const dentistOptions = dentists.map((dentist) =>
    '<option value="' + Number(dentist.id) + '">' + escapeHtml(dentist.full_name) +
    (dentist.specialization ? ' (' + escapeHtml(dentist.specialization) + ')' : '') + '</option>').join('');

  const now = new Date();
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(now);
  const clinicTimeNow = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now);
  const requestKey = createRecordRequestKey();

  const modalResult = openModal('Add Clinical Record',
    '<form id="form-add-record">' +
    '<div class="form-group">' +
      '<label for="m-rec-patient-id">Patient <span class="required-mark">*</span></label>' +
      '<select id="m-rec-patient-id" required>' +
        '<option value="">-- Choose a patient (A–Z) --</option>' + patientOptions +
      '</select>' +
      '<span class="field-hint">Registered patients only. Contact and age fill automatically.</span>' +
    '</div>' +
    '<div id="m-rec-patient-banner" class="ehr-alert hidden" role="alert"></div>' +
    '<div class="form-group"><label for="m-rec-contact">Contact Number <span class="required-mark">*</span></label>' +
      '<input type="text" id="m-rec-contact" maxlength="40" required placeholder="Filled from patient profile">' +
      '<span class="field-hint" id="m-rec-age-hint"></span>' +
    '</div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-service">Service / Procedure <span class="required-mark">*</span></label>' +
        '<select id="m-rec-service" required><option value="">-- Choose a Service --</option>' + serviceOptions + '</select></div>' +
      '<div class="form-group"><label for="m-rec-dentist">Attending Doctor <span class="required-mark">*</span></label>' +
        '<select id="m-rec-dentist" required><option value="">-- Choose a Doctor --</option>' + dentistOptions + '</select></div>' +
    '</div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-date">Date <span class="required-mark">*</span></label>' +
        '<input type="date" id="m-rec-date" value="' + localToday + '" max="' + localToday + '" required></div>' +
      '<div class="form-group"><label for="m-rec-time">Time <span class="required-mark">*</span></label>' +
        '<input type="time" id="m-rec-time" step="60" value="' + escapeHtml(clinicTimeNow) + '" required></div>' +
    '</div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-chief">Chief Complaint</label>' +
        '<input type="text" id="m-rec-chief" maxlength="255" placeholder="e.g. Toothache upper right"></div>' +
      '<div class="form-group"><label for="m-rec-diagnosis">Diagnosis</label>' +
        '<input type="text" id="m-rec-diagnosis" maxlength="255" placeholder="e.g. Dental Caries, Pulpitis"></div>' +
    '</div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-med-history">Medical history</label><textarea id="m-rec-med-history" rows="2" maxlength="5000"></textarea></div>' +
      '<div class="form-group"><label for="m-rec-dental-history">Dental history</label><textarea id="m-rec-dental-history" rows="2" maxlength="5000"></textarea></div>' +
    '</div>' +
    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-allergies">Allergies</label><textarea id="m-rec-allergies" rows="2" maxlength="5000"></textarea></div>' +
      '<div class="form-group"><label for="m-rec-current-meds">Current medications</label><textarea id="m-rec-current-meds" rows="2" maxlength="5000"></textarea></div>' +
    '</div>' +
    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-examination">Examination findings</label><textarea id="m-rec-examination" rows="2" maxlength="5000"></textarea></div>' +
      '<div class="form-group"><label for="m-rec-plan">Treatment plan</label><textarea id="m-rec-plan" rows="2" maxlength="5000"></textarea></div>' +
    '</div>' +

    '<div class="form-group"><label>Teeth treated (FDI)</label>' + toothGridHtml() +
      '<span class="field-hint">Select one or more teeth, or Full Mouth.</span></div>' +
    '<div class="form-group"><label>Tooth surfaces</label>' + surfaceChipsHtml() +
      '<span class="field-hint">M = Mesial, O = Occlusal, D = Distal, B = Buccal, L = Lingual, I = Incisal</span></div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-materials">Materials used</label>' +
        '<input type="text" id="m-rec-materials" maxlength="255" placeholder="e.g. Composite Shade A2"></div>' +
      '<div class="form-group"><label for="m-rec-anesthesia">Anesthesia used</label>' +
        '<input type="text" id="m-rec-anesthesia" maxlength="255" placeholder="e.g. 2% Lidocaine"></div>' +
    '</div>' +

    '<div class="form-group"><label for="m-rec-notes">Clinical notes & post-op instructions</label>' +
      '<textarea id="m-rec-notes" rows="3" maxlength="5000" placeholder="Findings, technique, post-op instructions…"></textarea>' +
      '<div class="settings-card-actions" style="margin-top:0.4rem;padding-top:0;">' +
        NOTE_TEMPLATES.map((tpl, i) =>
          '<button type="button" class="btn btn-sm btn-outline" data-note-template="' + i + '">' + escapeHtml(tpl.label) + '</button>'
        ).join('') +
      '</div>' +
      '<span class="field-hint">Stored encrypted. Visible to treating staff and the linked patient.</span></div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-procedures">Procedures performed</label><textarea id="m-rec-procedures" rows="2" maxlength="5000"></textarea></div>' +
      '<div class="form-group"><label for="m-rec-prescribed-med">Medication prescribed</label><textarea id="m-rec-prescribed-med" rows="2" maxlength="5000"></textarea></div>' +
    '</div>' +
    '<div class="form-group"><label for="m-rec-recommendations">Follow-up recommendations</label><textarea id="m-rec-recommendations" rows="2" maxlength="5000"></textarea></div>' +

    '<div class="form-group"><label for="m-rec-followup">Recommended follow-up date</label>' +
      '<input type="date" id="m-rec-followup">' +
      '<span class="field-hint">Optional. Creates a Follow-ups task automatically when set.</span></div>' +
    '<div class="form-group"><label class="signup-consent-label"><input type="checkbox" id="m-rec-schedule-followups"> Schedule recurring orthodontic follow-up appointments</label>' +
      '<span class="field-hint">Appointments are added to the normal patient and admin appointment lists and use the clinic availability checks.</span></div>' +
    '<div id="m-rec-followup-appointments" class="hidden">' +
      '<div class="ehr-row">' +
        '<div class="form-group"><label for="m-rec-followup-date">First follow-up date</label><input type="date" id="m-rec-followup-date"></div>' +
        '<div class="form-group"><label for="m-rec-followup-time">Time</label><input type="time" id="m-rec-followup-time"></div>' +
      '</div>' +
      '<div class="ehr-row">' +
        '<div class="form-group"><label for="m-rec-visit-type">Visit type</label><input type="text" id="m-rec-visit-type" maxlength="80" value="Orthodontic braces adjustment"></div>' +
        '<div class="form-group"><label for="m-rec-followup-interval">Repeat every (weeks)</label><select id="m-rec-followup-interval"><option value="2">2 weeks</option><option value="4" selected>4 weeks</option><option value="6">6 weeks</option><option value="8">8 weeks</option></select></div>' +
      '</div>' +
      '<div class="form-group"><label for="m-rec-followup-count">Number of follow-up visits</label><select id="m-rec-followup-count"><option value="1">1 visit</option><option value="2">2 visits</option><option value="3" selected>3 visits</option><option value="4">4 visits</option><option value="6">6 visits</option><option value="12">12 visits</option></select></div>' +
    '</div>' +
    '</form>',
    [{ text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Save Record', class: 'btn-primary', value: true }]);

  wireOdontogram();

  const patientSelect = document.getElementById('m-rec-patient-id');
  const contactInput = document.getElementById('m-rec-contact');
  const ageHint = document.getElementById('m-rec-age-hint');
  const banner = document.getElementById('m-rec-patient-banner');
  const scheduleCheckbox = document.getElementById('m-rec-schedule-followups');
  const followupAppointmentsBox = document.getElementById('m-rec-followup-appointments');
  const followupDateInput = document.getElementById('m-rec-followup-date');
  const followupTimeInput = document.getElementById('m-rec-followup-time');
  scheduleCheckbox?.addEventListener('change', () => {
    const enabled = scheduleCheckbox.checked;
    followupAppointmentsBox?.classList.toggle('hidden', !enabled);
    if (followupDateInput) followupDateInput.required = enabled;
    if (followupTimeInput) followupTimeInput.required = enabled;
  });

  patientSelect?.addEventListener('change', () => {
    const opt = patientSelect.options[patientSelect.selectedIndex];
    if (!opt || !opt.value) {
      if (banner) { banner.classList.add('hidden'); banner.innerHTML = ''; }
      if (ageHint) ageHint.textContent = '';
      return;
    }
    const phone = opt.getAttribute('data-phone') || '';
    const age = opt.getAttribute('data-age') || '';
    const alert = opt.getAttribute('data-alert') || '';
    if (phone && contactInput) contactInput.value = phone;
    if (ageHint) ageHint.textContent = age ? 'Patient age: ' + age + ' years' : 'Patient age: not on file';
    if (banner) {
      if (alert) {
        banner.innerHTML = '<strong>Medical / emergency contact on file</strong>' + escapeHtml(alert);
        banner.classList.remove('hidden');
      } else {
        banner.innerHTML = '<strong>No emergency contact recorded</strong>Confirm allergies and medical history with the patient before treatment.';
        banner.classList.remove('hidden');
      }
    }
  });

  document.querySelectorAll('[data-note-template]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-note-template'));
      const ta = document.getElementById('m-rec-notes');
      const tpl = NOTE_TEMPLATES[idx];
      if (!ta || !tpl) return;
      ta.value = ta.value ? ta.value.trim() + '\n\n' + tpl.text : tpl.text;
      ta.focus();
    });
  });

  const recordForm = document.getElementById('form-add-record');
  const saveRecordButton = document.querySelector('#modal-footer .btn-primary');
  saveRecordButton?.addEventListener('click', (event) => {
    if (!recordForm.reportValidity()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (!patientSelect?.value) {
      event.preventDefault();
      event.stopImmediatePropagation();
      showToast('Choose a patient from the dropdown.', 'error');
      patientSelect?.focus();
    }
  }, true);

  const confirmed = await modalResult;
  if (!confirmed) return;

  const patientId = Number(patientSelect?.value || 0);
  const contact = document.getElementById('m-rec-contact').value.trim();
  const serviceId = document.getElementById('m-rec-service').value;
  const dentistId = document.getElementById('m-rec-dentist').value;
  const date = document.getElementById('m-rec-date').value;
  const time = document.getElementById('m-rec-time').value;
  const notes = (document.getElementById('m-rec-notes')?.value || '').trim();
  const chief = (document.getElementById('m-rec-chief')?.value || '').trim();
  const diagnosis = (document.getElementById('m-rec-diagnosis')?.value || '').trim();
  const materials = (document.getElementById('m-rec-materials')?.value || '').trim();
  const anesthesia = (document.getElementById('m-rec-anesthesia')?.value || '').trim();
  const followUp = (document.getElementById('m-rec-followup')?.value || '').trim();
  const scheduleFollowups = Boolean(scheduleCheckbox?.checked);
  const teeth = selectedTeeth();
  const surfaces = selectedSurfaces();

  if (!patientId) { showToast('Choose a patient from the dropdown.', 'error'); return; }
  if (!contact || !serviceId || !dentistId || !date || !time) {
    showToast('Please complete contact, service, doctor, date, and time.', 'error');
    return;
  }

  const selectedOption = patientSelect.options[patientSelect.selectedIndex];
  const patientName = (selectedOption?.textContent || '').split(' — ')[0].trim();

  const res = await api.post('records/add.php', {
    patient_id: patientId,
    patient_name: patientName,
    dentist_id: parseInt(dentistId),
    service_id: parseInt(serviceId),
    patient_contact: contact,
    record_date: date,
    record_time: time,
    clinical_notes: notes,
    medical_history: document.getElementById('m-rec-med-history')?.value.trim() || '',
    dental_history: document.getElementById('m-rec-dental-history')?.value.trim() || '',
    allergies: document.getElementById('m-rec-allergies')?.value.trim() || '',
    current_medications: document.getElementById('m-rec-current-meds')?.value.trim() || '',
    examination_findings: document.getElementById('m-rec-examination')?.value.trim() || '',
    treatment_plan: document.getElementById('m-rec-plan')?.value.trim() || '',
    procedures_performed: document.getElementById('m-rec-procedures')?.value.trim() || '',
    prescribed_medication: document.getElementById('m-rec-prescribed-med')?.value.trim() || '',
    follow_up_recommendations: document.getElementById('m-rec-recommendations')?.value.trim() || '',
    chief_complaint: chief,
    diagnosis: diagnosis,
    teeth_treated: teeth,
    tooth_surfaces: surfaces,
    materials_used: materials,
    anesthesia_used: anesthesia,
    follow_up_date: followUp || null,
    request_key: requestKey,
    schedule_followups: scheduleFollowups,
    followup_appointment_date: followupDateInput?.value || '',
    followup_appointment_time: followupTimeInput?.value || '',
    visit_type: document.getElementById('m-rec-visit-type')?.value.trim() || 'Orthodontic follow-up',
    followup_interval_weeks: Number(document.getElementById('m-rec-followup-interval')?.value || 4),
    followup_count: Number(document.getElementById('m-rec-followup-count')?.value || 1),
  });
  if (res.success) {
    const seriesCount = Number(res.data?.followup_appointments || 0);
    const statuses = res.data?.followup_email_statuses || [];
    const emailsSent = statuses.filter((item) => item.status === 'sent').length;
    const emailsNotSent = statuses.filter((item) => item.status !== 'sent').length;
    const followupMessage = seriesCount
      ? 'Clinical record added and ' + seriesCount + ' follow-up appointment(s) requested. ' + emailsSent + ' patient email(s) sent' + (emailsNotSent ? '; ' + emailsNotSent + ' not sent.' : '.')
      : '';
    showToast(seriesCount ? followupMessage : (followUp ? 'Clinical record added (follow-up task created).' : 'Clinical record added.'), emailsNotSent ? 'error' : 'success');
    closeModal();
    recordsPage = 1;
    await renderAdminRecords();
  } else {
    showToast(res.message || 'Failed to add record.', 'error');
  }
}

async function openRecordImages(recordId) {
  const detail = await api.get('records/detail.php?id=' + encodeURIComponent(recordId));
  if (!detail.success) { showToast(detail.message || 'The visit record could not be loaded.', 'error'); return; }
  const record = detail.data || {};
  const today = new Date();
  const todayString = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
  const body = '<p class="field-hint"><strong>' + escapeHtml(record.patient_name || 'Patient') + '</strong> · ' +
    escapeHtml(record.record_date || '') + ' · ' + escapeHtml(record.treatment_procedure || record.visit_type || 'Dental visit') + '</p>' +
    '<p class="field-hint">JPEG, PNG, or WebP; up to 10 MB per image. Images are stored privately and only shown to authorized users.</p>' +
    '<div id="record-images-list" class="clinical-images-grid" aria-live="polite">Loading images…</div>' +
    '<div class="form-group"><label for="record-image-files">X-rays or photos</label><input id="record-image-files" type="file" accept="image/jpeg,image/png,image/webp" multiple></div>' +
    '<div class="ehr-row"><div class="form-group"><label for="record-image-date">Image date</label><input id="record-image-date" type="date" value="' + todayString + '"></div>' +
    '<div class="form-group"><label for="record-image-description">Description</label><input id="record-image-description" type="text" maxlength="500" placeholder="e.g. Bitewing, upper right"></div></div>';
  const modalResult = openModal('Clinical Images', body, [
    { text: 'Close', class: 'btn-outline', value: false },
    { text: 'Upload images', class: 'btn-primary', value: async () => {
      const input = document.getElementById('record-image-files');
      const files = Array.from(input?.files || []);
      if (!files.length) { showToast('Choose at least one image to upload.', 'error'); return false; }
      const date = document.getElementById('record-image-date')?.value || '';
      const description = document.getElementById('record-image-description')?.value || '';
      const button = document.querySelector('#modal-footer .btn-primary');
      const restoreButton = setButtonLoading(button, 'Uploading…');
      try {
        let uploadedCount = 0;
        for (const file of files) {
          const form = new FormData();
          form.append('record_id', String(recordId));
          form.append('image_date', date);
          form.append('description', description);
          form.append('image', file);
          const result = await api.upload('records/images.php', form);
          if (!result.success) {
            if (uploadedCount > 0 && input) input.value = '';
            showToast((uploadedCount ? uploadedCount + ' image(s) uploaded. ' : '') + (result.message || 'An image could not be uploaded. Select only the remaining image(s) to retry.'), 'error');
            await loadImages();
            return false;
          }
          uploadedCount++;
        }
        if (input) input.value = '';
        showToast(files.length + ' image(s) uploaded.');
        await loadImages();
      } finally { restoreButton(); }
      return false;
    } },
  ]);
  async function loadImages() {
    const host = document.getElementById('record-images-list');
    if (!host) return;
    const restoreRegion = setRegionLoading(host, 'Loading clinical images…');
    const result = await api.get('records/images.php?record_id=' + encodeURIComponent(recordId));
    restoreRegion?.();
    if (!result.success) { host.textContent = result.message || 'Could not load images.'; return; }
    const images = result.data || [];
    host.innerHTML = images.length ? images.map((image) => {
      const src = new URL('./api/records/image.php?id=' + Number(image.id), document.baseURI).href;
      return '<figure><img src="' + escapeHtml(src) + '" alt="' + escapeHtml(image.description || 'Clinical image') + '" loading="lazy">' +
        '<figcaption><strong>' + escapeHtml(image.description || 'Clinical image') + '</strong><span>' + escapeHtml(image.image_date || '') + ' · ' + escapeHtml(image.uploader || 'Clinic staff') + '</span>' +
        '<button type="button" class="btn btn-sm btn-outline" data-delete-clinical-image="' + Number(image.id) + '">Remove image</button></figcaption></figure>';
    }).join('') : '<p class="text-sub">No images are attached to this record yet.</p>';
  }
  const imageList = document.getElementById('record-images-list');
  imageList?.addEventListener('click', async (event) => {
    const removeButton = event.target.closest('[data-delete-clinical-image]');
    if (!removeButton) return;
    const imageId = Number(removeButton.dataset.deleteClinicalImage);
    if (!imageId || !await confirmModal({ title: 'Remove clinical image', message: 'Remove this image from the patient visit record? This cannot be undone.' })) return;
    removeButton.disabled = true;
    const response = await api.del('records/images.php', { image_id: imageId });
    if (!response.success) {
      showToast(response.message || 'The image could not be removed.', 'error');
      removeButton.disabled = false;
      return;
    }
    showToast('Clinical image removed.');
    await loadImages();
  });
  await loadImages();
  await modalResult;
  await renderAdminRecords();
}

/** Wire the page up once the shell has rendered. */
export function initRecords(context) {
  recordsHost = {
    role: context.role || '',
    showPatientProfile: typeof context.showPatientProfile === 'function'
      ? context.showPatientProfile
      : null,
  };
  const addButton = document.getElementById('btn-modal-record');
  if (addButton) addButton.addEventListener('click', openRecordForm);

  // Archive-style filters: search applies as you type, the rest on change.
  let recordsFilterTimer;
  const applyRecordFilters = () => {
    clearTimeout(recordsFilterTimer);
    recordsPage = 1;
    recordsFilterTimer = setTimeout(renderAdminRecords, 180);
  };
  document.getElementById('records-search')?.addEventListener('input', applyRecordFilters);
  ['records-type-filter', 'records-date-from', 'records-date-to'].forEach((id) =>
    document.getElementById(id)?.addEventListener('change', applyRecordFilters));

  const tbody = document.getElementById('admin-records-tbody');
  tbody?.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-patient-profile]');
    if (!trigger) return;
    const id = Number(trigger.getAttribute('data-patient-profile'));
    if (id > 0 && typeof recordsHost.showPatientProfile === 'function') {
      recordsHost.showPatientProfile(id);
    }
  });
  tbody?.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-record-action][data-record-id]');
    if (!button) return;
    const id = Number(button.getAttribute('data-record-id'));
    const action = button.getAttribute('data-record-action');
    if (!id || !['complete', 'archive', 'images', 'details'].includes(action)) return;

    if (action === 'details') {
      await showClinicalRecordDetails(id);
      return;
    }

    if (action === 'images') {
      await openRecordImages(id);
      return;
    }

    if (action === 'complete') {
      const confirmed = await confirmModal({ title: 'Complete Clinical Record', message: 'Mark this clinical record as complete?' });
      if (!confirmed) return;
      button.disabled = true;
      let result;
      try {
        result = await api.patch('records/status.php', { id, status: 'Completed' });
      } catch (error) {
        console.error('Clinical record completion failed:', error);
        showToast('Could not complete this record. Please try again.', 'error');
        button.disabled = false;
        return;
      }
      if (!result.success) {
        showToast(result.message || 'Could not complete this record.', 'error');
        button.disabled = false;
        return;
      }
      showToast('Clinical record marked complete.');
      renderAdminRecords().catch((error) => console.error('Clinical record list refresh failed:', error));
      return;
    }

    const confirmed = await confirmModal({ title: 'Archive Dental Record', message: 'Move this clinical record to the archive? You can restore it later.', danger: true });
    if (!confirmed) return;
    button.disabled = true;
    let result;
    try {
      result = await api.del('users/delete.php', { id, table: 'dental_records' });
    } catch (error) {
      console.error('Clinical record archive failed:', error);
      showToast('Could not archive this record. Please try again.', 'error');
      button.disabled = false;
      return;
    }
    if (!result.success) {
      showToast(result.message || 'Could not archive this record.', 'error');
      button.disabled = false;
      return;
    }
    showToast('Clinical record moved to archive.');
    renderAdminRecords().catch((error) => console.error('Clinical record list refresh failed:', error));
  });
}
