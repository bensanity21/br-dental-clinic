// scripts/modules/appointments.js - patient/admin appointment tables, cancel/reschedule.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=6';
import { showClinicalRecordDetails } from './record-view.js?v=1';
import { setButtonLoading } from '../loading.js?v=1';
import { statusBadge } from '../status-badge.js?v=1';

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   getRole: () => string,
 *   refreshNotifications: () => Promise<void>|void,
 * }} deps
 */
export function createAppointments({ el, getRole, refreshNotifications }) {
  let adminApptPage = 1;
  let patientAppointmentsRefreshInFlight = false;

  function paymentSummary(appointment, allowUpdate = false) {
    if (!appointment.payment_method) return 'Not recorded';
    const amount = Number(appointment.payment_amount);
    const amountText = Number.isFinite(amount) ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
    const status = appointment.payment_status || 'Pending';
    const action = allowUpdate && status === 'Pending' && appointment.status !== 'Cancelled'
      ? '<button type="button" class="btn btn-sm btn-outline" data-payment-appointment="' + Number(appointment.id) + '">Confirm receipt</button>'
      : allowUpdate && status === 'Paid'
        ? '<button type="button" class="btn btn-sm btn-outline" data-payment-receipt="' + Number(appointment.id) + '">View / Print receipt</button>'
        : '';
    const created = appointment.payment_created_at ? '<div class="text-sub">Recorded ' + escapeHtml(appointment.payment_created_at) + '</div>' : '';
    const paid = status === 'Paid' && appointment.payment_paid_at ? '<div class="text-sub">Received ' + escapeHtml(appointment.payment_paid_at) + '</div>' : '';
    const state = status === 'Paid' ? 'received' : 'preference only';
    return '<strong>' + amountText + '</strong><div>Preferred: ' + escapeHtml(appointment.payment_method) + ' · ' + state + '</div>' + created + paid + action;
  }

  async function showRecordImages(recordId) {
    const detail = await api.get('records/detail.php?id=' + encodeURIComponent(recordId));
    if (!detail.success) { showToast(detail.message || 'The visit record could not be loaded.', 'error'); return; }
    const record = detail.data || {};
    const result = await api.get('records/images.php?record_id=' + encodeURIComponent(recordId));
    if (!result.success) { showToast(result.message || 'Could not load clinical images.', 'error'); return; }
    const images = result.data || [];
    const context = '<p class="field-hint"><strong>' + escapeHtml(record.patient_name || 'Patient') + '</strong> · ' +
      escapeHtml(record.record_date || '') + ' · ' + escapeHtml(record.treatment_procedure || record.visit_type || 'Dental visit') + '</p>';
    const body = context + (images.length ? '<div class="clinical-images-grid">' + images.map((image) => {
      const src = new URL('./api/records/image.php?id=' + Number(image.id), document.baseURI).href;
      return '<figure><img src="' + escapeHtml(src) + '" alt="' + escapeHtml(image.description || 'Clinical image') + '" loading="lazy">' +
        '<figcaption><strong>' + escapeHtml(image.description || 'Clinical image') + '</strong><span>' + escapeHtml(image.image_date || '') + '</span></figcaption></figure>';
    }).join('') + '</div>' : '<p class="text-sub">No images are attached to this record.</p>');
    openModal('Clinical Images', body, [{ text: 'Close', class: 'btn-primary', value: false }]);
  }

  async function renderPatientRecords() {
    const tbody = document.getElementById('patient-records-tbody');
    if (!tbody) return;
    const result = await api.get('records/mine.php?page=1&limit=50');
    if (!result.success) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">Clinical history could not be loaded.</td></tr>';
      return;
    }
    const records = result.data || [];
    if (!records.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No clinical records are available yet.</td></tr>';
      return;
    }
    tbody.innerHTML = records.map((record) => {
      const summary = [
        record.chief_complaint && ('Concern: ' + record.chief_complaint),
        record.diagnosis && ('Diagnosis: ' + record.diagnosis),
        record.examination_findings && ('Exam: ' + record.examination_findings),
        record.treatment_plan && ('Plan: ' + record.treatment_plan),
        record.prescribed_medication && ('Medication: ' + record.prescribed_medication),
        record.clinical_notes,
      ].filter(Boolean).join(' · ');
      return '<tr data-focus-key="record-' + Number(record.id) + '"><td>' + escapeHtml(record.record_date || '') + '</td>' +
        '<td>' + escapeHtml(record.treatment_procedure || 'Dental visit') + (record.visit_type ? '<div class="text-sub">' + escapeHtml(record.visit_type) + '</div>' : '') + '</td>' +
        '<td>' + escapeHtml(summary || 'Visit details recorded by the clinic.') + '</td>' +
        '<td>' + escapeHtml(record.follow_up_date || '—') + '</td>' +
        '<td><button type="button" class="btn btn-sm btn-outline" data-patient-record-details="' + Number(record.id) + '">Details</button> ' +
          (Number(record.image_count) > 0 ? '<button type="button" class="btn btn-sm btn-outline" data-patient-record-images="' + Number(record.id) + '">Images (' + Number(record.image_count) + ')</button>' : '') + '</td></tr>';
    }).join('');
  }

  function renderPaginationNav(nav, pagination, onPage) {
    if (!nav) return;
    if (!pagination || !pagination.total_pages || pagination.total_pages <= 1) {
      nav.innerHTML = '';
      return;
    }
    const page = Number(pagination.page) || 1;
    const pages = Number(pagination.total_pages) || 1;
    const total = Number(pagination.total) || 0;
    const numbers = [...new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
    let previous = 0;
    const items = numbers.map((n) => {
      const gap = n - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
      previous = n;
      return gap + '<button type="button" class="pagination-page' + (n === page ? ' is-active' : '') + '" data-page="' + n + '"' + (n === page ? ' aria-current="page"' : '') + '>' + n + '</button>';
    }).join('');
    nav.innerHTML =
      '<button type="button" class="pagination-page" data-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>‹</button>' +
      items +
      '<button type="button" class="pagination-page" data-page="' + Math.min(pages, page + 1) + '" aria-label="Next page"' + (page >= pages ? ' disabled' : '') + '>›</button>' +
      '<span class="pagination-count">' + total + ' records</span>';
    nav.onclick = (event) => {
      const btn = event.target.closest('[data-page]');
      if (!btn || btn.disabled) return;
      const next = Number(btn.getAttribute('data-page'));
      if (next && next !== page) onPage(next);
    };
  }

  function printPaymentReceipt(receipt) {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      showToast('Allow pop-ups to open the printable receipt.', 'error');
      return false;
    }
    const safe = (value) => escapeHtml(String(value ?? '—'));
    const amount = Number(receipt.amount);
    const amountText = Number.isFinite(amount)
      ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '—';
    printWindow.document.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Payment receipt</title>' +
      '<style>body{font:15px/1.55 Arial,sans-serif;color:#17212b;word-spacing:.04em;margin:40px auto;max-width:720px;padding:0 24px}header{text-align:center;border-bottom:2px solid #167b69;padding-bottom:18px;margin-bottom:28px}h1{font-size:24px;margin:0 0 8px}p{margin:10px 0}.label{color:#58656d;display:inline-block;min-width:145px}.total{font-size:21px;font-weight:bold;border-top:1px solid #ccd5d2;margin-top:24px;padding-top:18px}@media print{body{margin:0 auto}}</style></head><body>' +
      '<header><h1>' + safe(receipt.clinic_name || 'BR Dental Clinic') + '</h1><p>' + safe(receipt.clinic_address) + '</p><p>' + safe(receipt.clinic_phone) + '</p></header>' +
      '<h2>Payment receipt</h2><p><span class="label">Receipt:</span> BR-' + Number(receipt.payment_id) + '</p>' +
      '<p><span class="label">Date received:</span> ' + safe(receipt.paid_at) + '</p>' +
      '<p><span class="label">Patient:</span> ' + safe(receipt.patient_name) + '</p>' +
      '<p><span class="label">Appointment:</span> ' + safe(receipt.appointment_date) + ' · ' + safe(receipt.time_slot) + '</p>' +
      '<p><span class="label">Service:</span> ' + safe(receipt.service_name) + '</p>' +
      '<p><span class="label">Dentist:</span> ' + safe(receipt.dentist_name) + '</p>' +
      '<p><span class="label">Payment method:</span> ' + safe(receipt.method) + '</p>' +
      '<p><span class="label">Received by:</span> ' + safe(receipt.verified_by) + '</p>' +
      '<p class="total">Amount received: ' + amountText + ' ' + safe(receipt.currency || 'PHP') + '</p>' +
      '<script>window.addEventListener("load",function(){window.print()})<\/script></body></html>');
    printWindow.opener = null;
    printWindow.document.close();
    return true;
  }

  async function openPaymentReceipt(appointmentId) {
    const result = await api.get('payments/receipt.php?appointment_id=' + encodeURIComponent(appointmentId));
    if (!result.success) {
      showToast(result.message || 'Could not load the payment receipt.', 'error');
      return;
    }
    const receipt = result.data || {};
    const amount = Number(receipt.amount);
    const amountText = Number.isFinite(amount)
      ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : '—';
    const safe = (value) => escapeHtml(String(value ?? '—'));
    const body = '<section class="card receipt-preview"><p><strong>' + safe(receipt.clinic_name || 'BR Dental Clinic') + '</strong></p>' +
      '<p>' + safe(receipt.clinic_address) + '</p><p>' + safe(receipt.clinic_phone) + '</p><hr>' +
      '<p><strong>Receipt BR-' + Number(receipt.payment_id) + '</strong> · ' + safe(receipt.paid_at) + '</p>' +
      '<p>Patient: ' + safe(receipt.patient_name) + '</p><p>Appointment: ' + safe(receipt.appointment_date) + ' · ' + safe(receipt.time_slot) + '</p>' +
      '<p>Service: ' + safe(receipt.service_name) + '</p><p>Dentist: ' + safe(receipt.dentist_name) + '</p>' +
      '<p>Payment method: ' + safe(receipt.method) + '</p><p>Received by: ' + safe(receipt.verified_by) + '</p>' +
      '<p><strong>Amount received: ' + amountText + ' ' + safe(receipt.currency || 'PHP') + '</strong></p></section>';
    await openModal('Payment receipt', body, [
      { text: 'Close', class: 'btn-outline', value: false },
      { text: 'Print receipt', class: 'btn-primary', value: () => printPaymentReceipt(receipt) },
    ]);
  }

  async function renderPatientAppointments(seedAppointment = null) {
    const res = await api.get('appointments/mine.php');
    if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
    const appts = res.data || [];
    if (seedAppointment?.id && !appts.some((appointment) => Number(appointment.id) === Number(seedAppointment.id))) {
      appts.unshift(seedAppointment);
    }
    const followupAppointments = appts.filter((appointment) =>
      appointment.visit_type || appointment.source_record_id || appointment.source_appointment_id
    );
    const manilaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    const upcomingFollowups = followupAppointments.filter((appointment) =>
      String(appointment.appointment_date || '') >= manilaToday
      && !['Completed', 'Cancelled', 'No-show'].includes(appointment.status)
    );
    const pastFollowups = followupAppointments.filter((appointment) => !upcomingFollowups.includes(appointment));
    const renderFollowupRows = (items, emptyMessage) => items.length
      ? items.map((appointment) => '<tr data-focus-key="appointment-' + Number(appointment.id) + '">' +
        '<td>' + escapeHtml(appointment.appointment_date || '—') + ' · ' + escapeHtml(appointment.time_slot || '—') + '</td>' +
        '<td>' + escapeHtml(appointment.dentist_name || '—') + '</td>' +
        '<td>' + escapeHtml(appointment.visit_type || appointment.service_name || 'Follow-up visit') + '</td>' +
        '<td>' + statusBadge(appointment.status || 'Pending') + '</td>' +
        '</tr>').join('')
      : '<tr><td colspan="4" class="empty-cell">' + escapeHtml(emptyMessage) + '</td></tr>';
    const upcomingFollowupsBody = document.getElementById('patient-followups-upcoming');
    const pastFollowupsBody = document.getElementById('patient-followups-past');
    if (upcomingFollowupsBody) upcomingFollowupsBody.innerHTML = renderFollowupRows(upcomingFollowups, 'No upcoming follow-up checkups.');
    if (pastFollowupsBody) pastFollowupsBody.innerHTML = renderFollowupRows(pastFollowups, 'No past follow-up checkups.');
    if (el.patientAppointmentsTbody) {
      if (appts.length === 0) {
        el.patientAppointmentsTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No appointments found.</td></tr>';
      } else {
        el.patientAppointmentsTbody.innerHTML = appts.map((a) => (
          '<tr data-focus-key="appointment-' + Number(a.id) + '">' +
          '<td>' + escapeHtml(a.appointment_date) + ' at ' + escapeHtml(a.time_slot) + '</td>' +
          '<td>' + escapeHtml(a.service_name || '') + (a.visit_type ? '<div class="text-sub">' + escapeHtml(a.visit_type) + '</div>' : '') + '</td>' +
          '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
          '<td>' + statusBadge(a.status || 'Pending') + '</td>' +
          '<td>' + paymentSummary(a) + '</td>' +
          '<td>' + (a.status === 'Pending' || a.status === 'Approved'
            ? '<div class="action-links"><button type="button" class="action-link action-link--gray" data-patient-appointment-action="reschedule" data-appointment-id="' + Number(a.id) + '" data-appointment-date="' + escapeHtml(a.appointment_date) + '">Reschedule</button>' +
              '<button type="button" class="action-link action-link--red" data-patient-appointment-action="cancel" data-appointment-id="' + Number(a.id) + '">Cancel</button></div>'
            : '-') + '</td>' +
          '</tr>'
        )).join('');
      }
    }
    await renderPatientRecords();
  }

  function startPatientAppointmentPolling() {
    const refreshWhenVisible = async () => {
      if (getRole() !== 'patient' || document.visibilityState !== 'visible'
          || !document.getElementById('view-patient-appointments')?.classList.contains('active')
          || patientAppointmentsRefreshInFlight) return;
      patientAppointmentsRefreshInFlight = true;
      try {
        await renderPatientAppointments();
      } finally {
        patientAppointmentsRefreshInFlight = false;
      }
    };
    window.setInterval(refreshWhenVisible, 10000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('brdentalclinic:notifications-updated', refreshWhenVisible);
  }

  // Sorting: Pending rows always stay on top (server side); the chosen column
  // toggles descending -> ascending, starting with descending.
  const adminApptSort = { key: 'date', dir: 'desc' };
  let adminApptFocusId = 0;

  function adminAppointmentQuery() {
    const params = new URLSearchParams({ page: String(adminApptPage), limit: '50', sort: adminApptSort.key, dir: adminApptSort.dir });
    const status = el.adminAppointmentFilter?.value || 'ALL';
    if (status !== 'ALL') params.set('status', status);
    const q = document.getElementById('admin-apt-search')?.value.trim() || '';
    if (q) params.set('q', q);
    const from = document.getElementById('admin-apt-date-from')?.value || '';
    const to = document.getElementById('admin-apt-date-to')?.value || '';
    if (from) params.set('date_from', from);
    if (to) params.set('date_to', to);
    if (adminApptFocusId) params.set('focus_id', String(adminApptFocusId));
    return params.toString();
  }

  function adminAppointmentFiltersActive() {
    return (el.adminAppointmentFilter?.value || 'ALL') !== 'ALL'
      || Boolean(document.getElementById('admin-apt-search')?.value.trim())
      || Boolean(document.getElementById('admin-apt-date-from')?.value)
      || Boolean(document.getElementById('admin-apt-date-to')?.value);
  }

  function updateAdminSortHeaders() {
    document.querySelectorAll('#admin-apt-sort-headers [data-sort]').forEach((button) => {
      const active = button.dataset.sort === adminApptSort.key;
      const th = button.closest('th');
      th?.setAttribute('aria-sort', active ? (adminApptSort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      button.classList.toggle('is-sorted', active);
      button.dataset.dir = active ? adminApptSort.dir : '';
    });
  }

  function bindAdminAppointmentFilters() {
    const search = document.getElementById('admin-apt-search');
    const from = document.getElementById('admin-apt-date-from');
    const to = document.getElementById('admin-apt-date-to');
    let filterTimer;
    const apply = () => {
      clearTimeout(filterTimer);
      adminApptPage = 1;
      filterTimer = setTimeout(renderAdminAppointments, 180);
    };
    search?.addEventListener('input', apply);
    [el.adminAppointmentFilter, from, to].forEach((field) => field?.addEventListener('change', apply));
    document.getElementById('admin-apt-sort-headers')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-sort]');
      if (!button) return;
      const key = button.dataset.sort;
      if (adminApptSort.key === key) adminApptSort.dir = adminApptSort.dir === 'desc' ? 'asc' : 'desc';
      else { adminApptSort.key = key; adminApptSort.dir = 'desc'; }
      adminApptPage = 1;
      updateAdminSortHeaders();
      renderAdminAppointments();
    });
    updateAdminSortHeaders();
  }

  async function renderAdminAppointments() {
    const res = await api.get('appointments/all.php?' + adminAppointmentQuery());
    adminApptFocusId = 0;
    if (!res.success) { showToast(res.message || 'Failed to load appointments.', 'error'); return; }
    const focus = res.focus || res.meta?.focus;
    if (focus?.found) adminApptPage = Number(focus.page) || 1;
    const appts = res.data || [];
    const pagination = res.pagination || res.meta?.pagination || null;
    const visibleAppointments = appts;
    if (el.adminAppointmentsTbody) {
      if (visibleAppointments.length === 0) {
        const emptyMessage = adminAppointmentFiltersActive() ? 'No appointments match these filters.' : 'No appointments found.';
        el.adminAppointmentsTbody.innerHTML = '<tr><td colspan="7" class="empty-cell">' + emptyMessage + '</td></tr>';
      } else {
        const role = getRole();
        // Colored text links (no border/background); same data-action hooks,
        // so the existing click handler and confirmation dialogs are unchanged.
        const actionLink = (a, action, label, tone) =>
          '<button type="button" class="action-link action-link--' + tone + '" data-id="' + Number(a.id) + '" data-action="' + action + '" aria-label="' + label + ' appointment">' + label + '</button>';
        el.adminAppointmentsTbody.innerHTML = visibleAppointments.map((a) => {
          let actions;
          if (a.status === 'Pending') {
            actions = actionLink(a, 'approve', 'Approve', 'green') +
                      actionLink(a, 'cancel', 'Cancel', 'red');
          } else if (a.status === 'Approved') {
            actions = actionLink(a, 'complete', 'Complete visit', 'green') +
                      actionLink(a, 'no-show', 'Mark as No Show', 'black') +
                      actionLink(a, 'cancel', 'Cancel', 'red');
          } else if (a.status === 'Rescheduled') {
            actions = actionLink(a, 'approve', 'Approve', 'green') +
                      actionLink(a, 'cancel', 'Cancel', 'red');
          } else {
            actions = '';
          }
          if (role === 'super-admin') actions += actionLink(a, 'archive', 'Delete', 'red');
          return (
            '<tr data-focus-key="appointment-' + Number(a.id) + '">' +
            '<td>' + escapeHtml(a.appointment_date) + ' (' + escapeHtml(a.time_slot) + ')</td>' +
            '<td>' + (role === 'super-admin' ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
            '<td>' + escapeHtml(a.service_name || '') + (a.visit_type ? '<div class="text-sub">' + escapeHtml(a.visit_type) + '</div>' : '') + '</td>' +
            '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
            '<td>' + statusBadge(a.status || 'Pending') + '</td>' +
            '<td>' + paymentSummary(a, role === 'super-admin' || role === 'secretary') + '</td>' +
            '<td><div class="action-links">' + actions + '</div></td>' +
            '</tr>'
          );
        }).join('');
      }
    }
    renderPaginationNav(document.getElementById('admin-appointments-pagination'), pagination, (page) => {
      adminApptPage = page;
      renderAdminAppointments();
    });
  }

  /** Open the page holding one appointment (from a notification): clear the
   *  filters and sort so the row is reachable, then load the page it is on. */
  async function focusAdminAppointment(id) {
    if (el.adminAppointmentFilter) el.adminAppointmentFilter.value = 'ALL';
    ['admin-apt-search', 'admin-apt-date-from', 'admin-apt-date-to'].forEach((fieldId) => {
      const field = document.getElementById(fieldId);
      if (field) field.value = '';
    });
    adminApptSort.key = 'date';
    adminApptSort.dir = 'desc';
    updateAdminSortHeaders();
    adminApptPage = 1;
    adminApptFocusId = Number(id) || 0;
    await renderAdminAppointments();
  }

  el.adminAppointmentsTbody?.addEventListener('click', async (event) => {
    const receiptButton = event.target.closest('[data-payment-receipt]');
    if (receiptButton) {
      await openPaymentReceipt(Number(receiptButton.dataset.paymentReceipt));
      return;
    }
    const button = event.target.closest('[data-payment-appointment]');
    if (!button || button.disabled) return;
    const appointmentId = Number(button.dataset.paymentAppointment);
    if (!appointmentId) return;
    const confirmed = await confirmModal({ title: 'Confirm Payment', message: 'Confirm that the clinic received the full payment for this appointment?' });
    if (!confirmed) return;
    button.disabled = true;
    const result = await api.patch('payments/update.php', { appointment_id: appointmentId });
    if (!result.success) {
      showToast(result.message || 'Payment could not be updated.', 'error');
      button.disabled = false;
      return;
    }
    showToast('Payment marked as received.');
    await renderAdminAppointments();
    await openPaymentReceipt(appointmentId);
  });

  document.getElementById('patient-records-tbody')?.addEventListener('click', (event) => {
    const detailsButton = event.target.closest('[data-patient-record-details]');
    if (detailsButton) {
      const id = Number(detailsButton.dataset.patientRecordDetails);
      if (id > 0) showClinicalRecordDetails(id);
      return;
    }
    const button = event.target.closest('[data-patient-record-images]');
    if (!button) return;
    const recordId = Number(button.dataset.patientRecordImages);
    if (recordId > 0) showRecordImages(recordId);
  });

  function localDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  async function renderAdminTodayAppointments() {
    if (!el.adminTodayTbody) return;
    const today = localDateKey();
    const res = await api.get(
      'appointments/all.php?date_from=' + encodeURIComponent(today) +
      '&date_to=' + encodeURIComponent(today) +
      '&limit=200'
    );
    if (!res.success) {
      el.adminTodayTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">Failed to load today\'s appointments.</td></tr>';
      return;
    }
    const todayAppts = (res.data || []).slice().sort((a, b) =>
      String(a.time_slot || '').localeCompare(String(b.time_slot || ''))
    );
    if (todayAppts.length === 0) {
      el.adminTodayTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No appointments today.</td></tr>';
      return;
    }
    const role = getRole();
    el.adminTodayTbody.innerHTML = todayAppts.map((a) => (
      '<tr>' +
      '<td>' + escapeHtml(a.time_slot) + '</td>' +
      '<td>' + (role === 'super-admin' ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
      '<td>' + escapeHtml(a.service_name || '') + '</td>' +
      '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
      '<td>' + statusBadge(a.status || 'Pending') + '</td>' +
      '</tr>'
    )).join('');
  }

  async function cancelApt(id) {
    const confirmed = await confirmModal({ title: 'Cancel Appointment', message: 'Are you sure you want to cancel this appointment?', danger: true });
    if (!confirmed) return;
    const cancelButton = document.querySelector('button[data-patient-appointment-action="cancel"][data-appointment-id="' + Number(id) + '"]');
    const restoreButton = setButtonLoading(cancelButton, 'Cancelling…');
    const res = await api.patch('appointments/status.php', { id, status: 'Cancelled' });
    if (res.success) {
      showToast('Appointment cancelled.');
      await renderPatientAppointments();
      await refreshNotifications();
    } else {
      showToast(res.message || 'Failed to cancel.', 'error');
      restoreButton();
    }
  }

  async function rescheduleApt(id, currentDate) {
    const body = '' +
      '<div class="form-group"><label for="resched-date">New date</label>' +
      '<input type="date" id="resched-date" value="' + escapeHtml(currentDate || '') + '" required></div>' +
      '<div class="form-group"><label for="resched-slot">New time slot</label>' +
      '<select id="resched-slot" required disabled><option value="">Choose a date first</option></select>' +
      '<span class="field-hint" id="resched-hint"></span></div>';

    openModal('Reschedule Appointment', body, [
      { text: 'Cancel', value: false, class: 'btn-outline' },
      {
        text: 'Reschedule',
        class: 'btn-primary',
        value: async () => {
          const newDate = document.getElementById('resched-date')?.value || '';
          const newSlot = document.getElementById('resched-slot')?.value || '';
          if (!newDate || !newSlot) {
            showToast('Choose a new date and time slot.', 'error');
            return false;
          }
          const res = await api.patch('appointments/reschedule.php', { id, appointment_date: newDate, time_slot: newSlot });
          if (res.success) {
            showToast('Appointment rescheduled. Awaiting approval.');
            await renderPatientAppointments();
            await refreshNotifications();
            return true;
          }
          showToast(res.message || 'Could not reschedule this appointment.', 'error');
          return false;
        },
      },
    ]);

    const dateField = document.getElementById('resched-date');
    const slotField = document.getElementById('resched-slot');
    const hint = document.getElementById('resched-hint');
    if (!dateField || !slotField) return;
    let slotRequestId = 0;

    const loadSlots = async () => {
      const chosenDate = dateField.value;
      const requestId = ++slotRequestId;
      if (!chosenDate) {
        slotField.disabled = true;
        slotField.innerHTML = '<option value="">Choose a date first</option>';
        if (hint) hint.textContent = 'Select a new date to view available times.';
        return;
      }
      slotField.disabled = true;
      slotField.innerHTML = '<option value="">Loading…</option>';
      if (hint) hint.textContent = '';
      const appts = await api.get('appointments/mine.php');
      if (requestId !== slotRequestId || dateField.value !== chosenDate) return;
      const mine = (appts.data || []).find((a) => Number(a.id) === Number(id));
      const dentistId = mine?.dentist_id;
      const serviceId = mine?.service_id;
      if (!appts.success || !dentistId || !serviceId) {
        slotField.innerHTML = '<option value="">Could not load available times</option>';
        if (hint) hint.textContent = 'Please try again or contact the clinic for help.';
        return;
      }
      const res = await api.get('appointments/slots.php?date=' + encodeURIComponent(chosenDate) + '&dentist_id=' + encodeURIComponent(dentistId) + '&service_id=' + encodeURIComponent(serviceId));
      if (requestId !== slotRequestId || dateField.value !== chosenDate) return;
      if (!res.success) {
        slotField.innerHTML = '<option value="">Could not load available times</option>';
        slotField.disabled = true;
        if (hint) hint.textContent = res.message || 'Please try again or choose another date.';
        return;
      }
      const slots = res.success ? (res.data?.slots || []) : [];
      const free = slots.filter((s) => typeof s === 'object' ? s.available : true);
      if (!free.length) {
        slotField.innerHTML = '<option value="">No free slots on this date</option>';
        slotField.disabled = true;
        if (hint) hint.textContent = 'Try another date — the clinic may be closed or fully booked.';
        return;
      }
      slotField.disabled = false;
      slotField.innerHTML = '<option value="">-- Choose a time --</option>' +
        free.map((s) => {
          const label = typeof s === 'object' ? s.time : s;
          return '<option value="' + escapeHtml(label) + '">' + escapeHtml(label) + '</option>';
        }).join('');
    };

    dateField.addEventListener('change', loadSlots);
    loadSlots();
  }

  return {
    renderPaginationNav,
    renderPatientAppointments,
    startPatientAppointmentPolling,
    renderAdminAppointments,
    focusAdminAppointment,
    bindAdminAppointmentFilters,
    renderAdminTodayAppointments,
    cancelApt,
    rescheduleApt,
  };
}
