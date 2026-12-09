// scripts/modules/records.js - the clinical "Dental Record" page.
//
// Structured EHR form: patient A-Z dropdown + odontogram + SOAP fields.
//   initRecords({ role, showPatientProfile })
//   await renderAdminRecords()

import { api, showToast, openModal, closeModal, escapeHtml } from '../portal-context.js?v=3';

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
      tbody.innerHTML = records.map((r) => {
        const patientCell = r.patient_id
          ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(r.patient_id) + '">' +
              '<strong>' + escapeHtml(r.patient_name || '') + '</strong></button>' +
              '<div class="text-sub">#' + Number(r.patient_id) + '</div>'
          : '<strong>' + escapeHtml(r.patient_name || '') + '</strong>';
        const teeth = r.teeth_treated
          ? '<div class="text-sub">Teeth: ' + escapeHtml(r.teeth_treated === 'FULL_MOUTH' ? 'Full mouth' : r.teeth_treated) +
            (r.tooth_surfaces ? ' · ' + escapeHtml(r.tooth_surfaces) : '') + '</div>'
          : '';
        const dx = r.diagnosis || r.chief_complaint
          ? '<div class="text-sub">' + escapeHtml([r.diagnosis, r.chief_complaint].filter(Boolean).join(' · ')) + '</div>'
          : '';
        return '<tr>' +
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
        '<td class="record-actions-cell">' +
          (r.status === 'Completed'
            ? '<span class="status-tag status-completed" role="status">Completed</span>'
            : '<button type="button" class="icon-action-button icon-action-success" data-record-action="complete" data-record-id="' + Number(r.id) + '" aria-label="Mark record #' + Number(r.id) + ' complete" title="Mark complete"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"></path></svg></button>') +
          '<button type="button" class="icon-action-button icon-action-danger" data-record-action="archive" data-record-id="' + Number(r.id) + '" aria-label="Archive dental record" title="Move to archive"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path></svg></button>' +
        '</td>' +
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
    showToast('Could not load services, doctors, or patients for the form.', 'error');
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
  const localToday = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');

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
        '<input type="date" id="m-rec-date" value="' + localToday + '" required></div>' +
      '<div class="form-group"><label for="m-rec-time">Time <span class="required-mark">*</span></label>' +
        '<input type="time" id="m-rec-time" required></div>' +
    '</div>' +

    '<div class="ehr-row">' +
      '<div class="form-group"><label for="m-rec-chief">Chief Complaint</label>' +
        '<input type="text" id="m-rec-chief" maxlength="255" placeholder="e.g. Toothache upper right"></div>' +
      '<div class="form-group"><label for="m-rec-diagnosis">Diagnosis</label>' +
        '<input type="text" id="m-rec-diagnosis" maxlength="255" placeholder="e.g. Dental Caries, Pulpitis"></div>' +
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

    '<div class="form-group"><label for="m-rec-followup">Recommended follow-up date</label>' +
      '<input type="date" id="m-rec-followup">' +
      '<span class="field-hint">Optional. Creates a Follow-ups task automatically when set.</span></div>' +
    '</form>',
    [{ text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Save Record', class: 'btn-primary', value: true }]);

  wireOdontogram();

  const patientSelect = document.getElementById('m-rec-patient-id');
  const contactInput = document.getElementById('m-rec-contact');
  const ageHint = document.getElementById('m-rec-age-hint');
  const banner = document.getElementById('m-rec-patient-banner');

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
    chief_complaint: chief,
    diagnosis: diagnosis,
    teeth_treated: teeth,
    tooth_surfaces: surfaces,
    materials_used: materials,
    anesthesia_used: anesthesia,
    follow_up_date: followUp || null,
  });
  if (res.success) {
    showToast(followUp ? 'Clinical record added (follow-up scheduled).' : 'Clinical record added.');
    closeModal();
    recordsPage = 1;
    await renderAdminRecords();
  } else {
    showToast(res.message || 'Failed to add record.', 'error');
  }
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
    if (!id || !['complete', 'archive'].includes(action)) return;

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
