import { api, openModal, escapeHtml, showToast } from '../portal-context.js?v=7';
import { formatClinicDate } from '../date-format.js?v=1';

const DETAIL_FIELDS = [
  ['Date', 'record_date'], ['Time', 'record_time'], ['Treatment / service', 'treatment_procedure'],
  ['Visit type', 'visit_type'],
  ['Attending dentist', 'dentist_name'], ['Chief complaint', 'chief_complaint'],
  ['Medical history', 'medical_history'], ['Dental history', 'dental_history'], ['Allergies', 'allergies'],
  ['Current medications', 'current_medications'], ['Examination findings', 'examination_findings'],
  ['Diagnosis', 'diagnosis'], ['Teeth treated (FDI)', 'teeth_treated'], ['Tooth surfaces', 'tooth_surfaces'],
  ['Materials used', 'materials_used'], ['Anesthesia used', 'anesthesia_used'],
  ['Treatment plan', 'treatment_plan'], ['Procedures performed', 'procedures_performed'],
  ['Medication prescribed', 'prescribed_medication'], ['Clinical notes', 'clinical_notes'],
  ['Follow-up recommendations', 'follow_up_recommendations'], ['Recommended follow-up date', 'follow_up_date'],
  ['Record status', 'status'],
];

export async function showClinicalRecordDetails(recordId, options = {}) {
  const result = await api.get('records/detail.php?id=' + encodeURIComponent(recordId));
  if (!result.success) { showToast(result.message || 'Could not load this clinical record.', 'error'); return false; }
  const record = result.data || {};
  const values = DETAIL_FIELDS.filter(([, key]) => record[key] !== null && record[key] !== undefined && String(record[key]).trim() !== '');
  const body = '<dl class="clinical-record-details">' + values.map(([label, key]) => {
    const isDate = ['record_date', 'follow_up_date'].includes(key);
    const value = isDate
      ? (options.formatDate ? options.formatDate(record[key]) : formatClinicDate(record[key]))
      : String(record[key]);
    return '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>';
  }).join('') + '</dl>' + (Number(record.image_count) > 0
    ? '<p class="field-hint">' + Number(record.image_count) + ' X-ray/photo attachment(s) are available from the record list.</p>' : '');
  await openModal('Dental Record Details', body, [{ text: 'Close', class: 'btn-primary', value: false }]);
  return true;
}
