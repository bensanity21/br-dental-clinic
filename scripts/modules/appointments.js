// scripts/modules/appointments.js - patient/admin appointment tables, cancel/reschedule.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=9';
import { showClinicalRecordDetails } from './record-view.js?v=6';
import { setButtonLoading } from '../loading.js?v=3';
import { statusBadge } from '../status-badge.js?v=1';
import { createPager } from '../pagination.js?v=1';
import { renderReceiptHtml, ensureReceiptStyles, printReceipt, downloadReceiptPdf } from '../receipt-view.js?v=1';
import { formatClinicDateTime } from '../date-format.js?v=1';

const RESCHEDULE_MODAL_KEY = 'br-dental-clinic-reschedule-modal';

function rescheduleModalKey(userId) {
  const id = Number(userId);
  return Number.isSafeInteger(id) && id > 0 ? RESCHEDULE_MODAL_KEY + ':' + id : '';
}

function clearRescheduleModalDraft(userId) {
  const key = rescheduleModalKey(userId);
  try { if (key) window.sessionStorage.removeItem(key); } catch { /* storage may be disabled */ }
}

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   getRole: () => string,
 *   getPatientId: () => number,
 *   refreshNotifications: () => Promise<void>|void,
 * }} deps
 */
export function createAppointments({ el, getRole, getPatientId, refreshNotifications }) {
  document.addEventListener('br:modal-closed', (event) => {
    if (event.detail?.title === 'Reschedule Appointment') clearRescheduleModalDraft(getPatientId?.());
  });
  const adminApptPager = createPager({
    bottom: 'admin-appointments-bottom-pagination', top: 'admin-appointments-top-pagination',
    noun: 'appointments', label: 'Appointment pages', onChange: () => renderAdminAppointments(),
  });
  let patientAppointmentsRefreshInFlight = false;

  // Coming back from PayMongo: /patient?view=appointments&online_payment=ID.
  // Read it now, before the portal tidies the address bar.
  let onlinePaymentReturn = (() => {
    const query = new URLSearchParams(location.search);
    const id = Number(query.get('online_payment'));
    return Number.isInteger(id) && id > 0 ? { id, cancelled: query.get('cancelled') === '1' } : null;
  })();
  const peso = (value) => '₱' + Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const patientDateTime = formatClinicDateTime;
  const manilaDateKey = (date = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  };
  const appointmentDateKey = (value) => String(value || '').slice(0, 10);
  const appointmentStatusKey = (value) => String(value || 'Pending').trim().toLowerCase();
  const patientSlotMinutes = (value) => {
    const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(value || '').trim());
    if (!match) return 0;
    return ((Number(match[1]) % 12) + (match[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(match[2]);
  };
  // Date on the first line and time on a muted second line, so long dates never wrap mid-way.
  function patientDateCell(date, time) {
    const [day, clock] = String(patientDateTime(date, time)).split(' · ');
    return '<span class="cell-primary cell-nowrap">' + escapeHtml(day || '') + '</span>' + (clock ? '<span class="cell-sub">' + escapeHtml(clock) + '</span>' : '');
  }
  let patientStatusFilter = 'All';
  let patientAppointmentsForFilter = [];

  function renderPatientAppointmentTable() {
    if (!el.patientAppointmentsTbody) return;
    const today = manilaDateKey();
    const visible = patientAppointmentsForFilter.filter((a) => {
      const status = appointmentStatusKey(a.status);
      if (patientStatusFilter === 'Pending') return status === 'pending';
      if (patientStatusFilter === 'Completed') return status === 'completed';
      if (patientStatusFilter === 'Cancelled') return status === 'cancelled';
      if (patientStatusFilter === 'Upcoming') return ['pending', 'approved', 'rescheduled'].includes(status) && appointmentDateKey(a.appointment_date) >= today;
      return true;
    });
    const liveStatus = document.getElementById('patient-appointments-filter-status');
    if (liveStatus) liveStatus.textContent = visible.length
      ? (visible.length + ' ' + (visible.length === 1 ? 'appointment' : 'appointments') + ' shown for ' + patientStatusFilter + '.')
      : (patientStatusFilter === 'All' ? 'No appointments yet. Your visits will appear here after you book.' : 'No ' + patientStatusFilter.toLowerCase() + ' appointments match this filter. Try another status or select All.');
    if (!visible.length) {
      const emptyMessage = patientStatusFilter === 'All'
        ? 'No appointments yet. Your visits will appear here after you book.'
        : 'No ' + patientStatusFilter.toLowerCase() + ' appointments match this filter. Try another status or select All.';
      el.patientAppointmentsTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">' + escapeHtml(emptyMessage) + '</td></tr>';
      return;
    }
    el.patientAppointmentsTbody.innerHTML = visible.map((a) => {
      return '<tr data-focus-key="appointment-' + Number(a.id) + '">' +
        '<td>' + patientDateCell(a.appointment_date, a.time_slot) + '</td>' +
        '<td><span class="cell-primary">' + escapeHtml(a.service_name || '') + '</span>' + (a.visit_type ? '<span class="cell-sub">' + escapeHtml(a.visit_type) + '</span>' : '') + '</td>' +
        '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
        '<td>' + statusBadge(a.status || 'Pending') + '</td>' +
        '<td>' + patientPaymentSummary(a) + '</td>' +
        '<td>' + (a.status === 'Pending' || a.status === 'Approved'
          ? '<div class="row-actions"><button type="button" class="row-btn" data-patient-appointment-action="reschedule" data-appointment-id="' + Number(a.id) + '" data-appointment-date="' + escapeHtml(a.appointment_date) + '">Reschedule</button>' +
            '<button type="button" class="row-btn row-btn--danger" data-patient-appointment-action="cancel" data-appointment-id="' + Number(a.id) + '">Cancel</button></div>'
          : '<span class="cell-empty" aria-label="No actions">—</span>') + '</td>' +
        '</tr>';
    }).join('');
  }

  document.querySelectorAll('[data-patient-status-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      patientStatusFilter = button.dataset.patientStatusFilter || 'All';
      document.querySelectorAll('[data-patient-status-filter]').forEach((filterButton) => {
        const active = filterButton === button;
        filterButton.classList.toggle('is-active', active);
        filterButton.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderPatientAppointmentTable();
    });
  });

  document.addEventListener('click', async (event) => {
    const details = event.target.closest?.('[data-patient-payment-details]');
    if (!details) return;
    const appointment = patientAppointmentsById.get(Number(details.dataset.patientPaymentDetails));
    if (!appointment) return;
    const total = Number(appointment.invoice_total) || 0;
    const paid = Number(appointment.invoice_paid) || 0;
    const due = Math.max(0, total - paid);
    await openModal('Payment details', '<div class="pay-sheet"><dl class="pay-sheet__rows">' +
      '<div><dt>Visit</dt><dd>' + escapeHtml(patientDateTime(appointment.appointment_date, appointment.time_slot)) + '</dd></div>' +
      '<div><dt>Service</dt><dd>' + escapeHtml(appointment.service_name || 'Dental visit') + '</dd></div>' +
      '<div><dt>Total</dt><dd>' + peso(total) + '</dd></div><div><dt>Paid</dt><dd>' + peso(paid) + '</dd></div></dl>' +
      '<div class="pay-sheet__total"><span>Remaining balance</span><strong>' + peso(due) + '</strong></div></div>',
      [{ text: 'Close', class: 'btn-primary', value: false }]);
  });

  async function confirmOnlinePaymentReturn() {
    if (!onlinePaymentReturn) return;
    const { id, cancelled } = onlinePaymentReturn;
    onlinePaymentReturn = null;
    if (cancelled) { showToast('Online payment was cancelled. You can try again or pay at the clinic.', 'info'); return; }
    const result = await api.post('payments/online-verify.php', { online_payment_id: id });
    if (result.success && result.data?.status === 'Paid') showToast('Payment received. Thank you!', 'success');
    else if (result.success) showToast('The payment was not completed. You can try again or pay at the clinic.', 'info');
    else showToast(result.message || 'Could not confirm the payment yet. Please refresh in a moment.', 'error');
  }

  /** The patient's own view of what the visit costs and what is left to pay. */
  const patientAppointmentsById = new Map();
  function payBadge(label, tone) {
    return '<span class="pay-badge pay-badge--' + tone + '">' + escapeHtml(label) + '</span>';
  }
  function patientPaymentSummary(appointment) {
    let amount = null;
    let badge = '';
    const meta = [];
    if (appointment.invoice_status) {
      const total = Number(appointment.invoice_total) || 0;
      const paid = Number(appointment.invoice_paid) || 0;
      amount = total;
      const state = appointment.invoice_status;
      badge = state === 'Paid' ? payBadge('Paid', 'paid')
        : state === 'Partially paid' ? payBadge('Partially paid', 'partial')
          : state === 'Cancelled' ? payBadge('Cancelled', 'muted') : total <= 0 ? payBadge('No charge', 'muted') : payBadge('Unpaid', 'due');
      if (paid > 0 && total - paid > 0.004) {
        meta.push('Paid ' + peso(paid) + ' · Balance <strong>' + peso(total - paid) + '</strong>');
        meta.push('<button type="button" class="pay-cell__link" data-patient-payment-details="' + Number(appointment.id) + '">View breakdown</button>');
      }
    } else if (appointment.payment_method) {
      const status = appointment.payment_status || 'Pending';
      amount = Number(appointment.payment_amount) || 0;
      badge = status === 'Paid' ? payBadge('Paid', 'paid') : status === 'Cancelled' ? payBadge('Cancelled', 'muted')
        : amount <= 0 ? payBadge('No charge', 'muted') : payBadge('Unpaid', 'due');
      if (amount <= 0 && status === 'Pending') { /* nothing to pay */ } else if (status === 'Paid' && appointment.payment_paid_at) meta.push('Paid on ' + escapeHtml(String(appointment.payment_paid_at).slice(0, 10)));
      else if (status === 'Pending' && !appointment.can_pay_online) meta.push('Pay at the clinic · ' + escapeHtml(appointment.payment_method));
    } else {
      return '<span class="text-sub">Not recorded</span>';
    }
    const button = appointment.can_pay_online && Number(appointment.amount_due) > 0
      ? '<button type="button" class="btn btn-sm btn-primary pay-cell__btn" data-pay-online="' + Number(appointment.id) + '">' +
        '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="10" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>' +
        'Pay ' + peso(appointment.amount_due) + '</button>'
      : '';
    return '<div class="pay-cell"><div class="pay-cell__top"><strong class="pay-cell__amount">' + peso(amount) + '</strong>' + badge + '</div>' +
      (meta.length ? '<div class="pay-cell__meta">' + meta.join('<br>') + '</div>' : '') + button + '</div>';
  }

  function onlinePaymentSummaryHtml(appointment) {
    const due = Number(appointment.amount_due) || 0;
    const rows = [['Treatment', escapeHtml(appointment.service_name || 'Dental visit')],
      ['Visit', escapeHtml(patientDateTime(appointment.appointment_date, appointment.time_slot))],
      ['Dentist', escapeHtml(appointment.dentist_name || '—')]];
    if (appointment.invoice_status && Number(appointment.invoice_paid) > 0) {
      rows.push(['Bill total', peso(appointment.invoice_total)], ['Already paid', '− ' + peso(appointment.invoice_paid)]);
    }
    return '<div class="pay-sheet">' +
      '<dl class="pay-sheet__rows">' + rows.map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('') + '</dl>' +
      '<div class="pay-sheet__total"><span>Amount to pay</span><strong>' + peso(due) + '</strong></div>' +
      '<p class="pay-sheet__methods-label">You can pay with</p>' +
      '<ul class="pay-sheet__methods"><li>GCash</li><li>Maya</li><li>Visa / Mastercard</li></ul>' +
      '<p class="pay-sheet__secure"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="10" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>' +
      'You\'ll finish paying on PayMongo\'s secure page, then come back here automatically. The clinic never sees your card or wallet details.</p>' +
      '<p class="pay-sheet__refund"><strong>Refunds:</strong> if your visit is cancelled after you pay, contact the clinic. The clinic refunds the amount to the same card or e-wallet you paid with.</p>' +
      '</div>';
  }

  document.addEventListener('click', async (event) => {
    const button = event.target.closest?.('[data-pay-online]');
    if (!button) return;
    const appointment = patientAppointmentsById.get(Number(button.dataset.payOnline));
    if (!appointment) return;
    const ok = await openModal('Review your payment', onlinePaymentSummaryHtml(appointment), [
      { text: 'Cancel', class: 'btn-outline', value: false },
      { text: 'Continue to pay ' + peso(appointment.amount_due), class: 'btn-primary', value: true },
    ]);
    if (ok !== true) return;
    const restore = setButtonLoading(button, 'Opening…');
    const result = await api.post('payments/online-start.php', { appointment_id: Number(button.dataset.payOnline) });
    if (result.success && result.data?.checkout_url) { window.location.assign(result.data.checkout_url); return; }
    restore();
    showToast(result.message || 'Could not start the online payment.', 'error');
    if (result.data?.online_payment_id) { onlinePaymentReturn = { id: result.data.online_payment_id, cancelled: false }; renderPatientAppointments(); }
  });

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
        const created = appointment.payment_created_at ? '<div class="text-sub">Recorded ' + escapeHtml(formatClinicDateTime(appointment.payment_created_at)) + '</div>' : '';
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
      escapeHtml(patientDateTime(record.record_date)) + ' · ' + escapeHtml(record.treatment_procedure || record.visit_type || 'Dental visit') + '</p>';
    const body = context + (images.length ? '<div class="clinical-images-grid">' + images.map((image) => {
      const src = new URL('./api/records/image.php?id=' + Number(image.id), document.baseURI).href;
      return '<figure><img src="' + escapeHtml(src) + '" alt="' + escapeHtml(image.description || 'Clinical image') + '" loading="lazy">' +
        '<figcaption><strong>' + escapeHtml(image.description || 'Clinical image') + '</strong><span>' + escapeHtml(patientDateTime(image.image_date)) + '</span></figcaption></figure>';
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
      return '<tr data-focus-key="record-' + Number(record.id) + '"><td><span class="cell-primary cell-nowrap">' + escapeHtml(patientDateTime(record.record_date)) + '</span></td>' +
        '<td><span class="cell-primary">' + escapeHtml(record.treatment_procedure || 'Dental visit') + '</span>' + (record.visit_type ? '<span class="cell-sub">' + escapeHtml(record.visit_type) + '</span>' : '') + '</td>' +
        '<td>' + (summary ? '<span class="cell-clamp" title="' + escapeHtml(summary) + '">' + escapeHtml(summary) + '</span>' : '<span class="cell-empty">No notes added</span>') + '</td>' +
        '<td>' + (record.follow_up_date ? '<span class="cell-nowrap">' + escapeHtml(patientDateTime(record.follow_up_date)) + '</span>' : '<span class="cell-empty" aria-label="No follow-up">—</span>') + '</td>' +
        '<td><div class="row-actions"><button type="button" class="row-btn" data-patient-record-details="' + Number(record.id) + '">View details</button>' +
          (Number(record.image_count) > 0 ? '<button type="button" class="row-btn" data-patient-record-images="' + Number(record.id) + '">Images (' + Number(record.image_count) + ')</button>' : '') + '</div></td></tr>';
    }).join('');
  }

  function renderPaginationNav(nav, pagination, onPage) {
    if (!nav) return;
    const page = Number(pagination?.page) || 1;
    const pages = Number(pagination?.total_pages) || 1;
    const total = Number(pagination?.total) || 0;
    if (!pagination || pages <= 1) { nav.innerHTML = total ? '<span class="text-sub">' + total + ' appointments</span>' : ''; return; }
    nav.innerHTML = '<button type="button" class="btn btn-sm btn-outline" data-page="' + Math.max(1, page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>' +
      '<span class="text-sub">Page ' + page + ' of ' + pages + ' · ' + total + ' appointments</span>' +
      '<button type="button" class="btn btn-sm btn-outline" data-page="' + Math.min(pages, page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Next</button>';
    nav.onclick = (event) => {
      const btn = event.target.closest('[data-page]');
      if (!btn || btn.disabled) return;
      const next = Number(btn.getAttribute('data-page'));
      if (next && next !== page) onPage(next);
    };
  }

  async function openPaymentReceipt(appointmentId) {
    const result = await api.get('payments/receipt.php?appointment_id=' + encodeURIComponent(appointmentId));
    if (!result.success) {
      showToast(result.message || 'Could not load the payment receipt.', 'error');
      return;
    }
    const receipt = result.data || {};
    ensureReceiptStyles();
    // Print and Download keep the dialog open (they return false).
    await openModal('Payment receipt', '<div class="receipt-dialog">' + renderReceiptHtml(receipt) + '</div>', [
      { text: 'Close', class: 'btn-outline', value: false },
      { text: 'Download PDF', class: 'btn-outline', value: () => { downloadReceiptPdf(appointmentId); showToast('Your receipt PDF download has started.'); return false; } },
      { text: 'Print receipt', class: 'btn-primary', value: () => {
        if (!printReceipt(receipt)) showToast('Allow pop-ups to open the printable receipt.', 'error');
        return false;
      } },
    ]);
  }

  async function renderPatientAppointments(seedAppointment = null) {
    await confirmOnlinePaymentReturn();
    const recordsReady = renderPatientRecords();
    const res = await api.get('appointments/mine.php');
    if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
    const appts = (res.data || []).slice();
    patientAppointmentsById.clear();
    appts.forEach((appointment) => patientAppointmentsById.set(Number(appointment.id), appointment));
    if (seedAppointment?.id && !appts.some((appointment) => Number(appointment.id) === Number(seedAppointment.id))) {
      appts.unshift(seedAppointment);
    }
    const patientStatusOrder = { pending: 0, approved: 1, completed: 2, cancelled: 3 };
    const manilaToday = manilaDateKey();
    appts.sort((a, b) => {
      const aUpcoming = ['pending', 'approved', 'rescheduled'].includes(appointmentStatusKey(a.status)) && appointmentDateKey(a.appointment_date) >= manilaToday;
      const bUpcoming = ['pending', 'approved', 'rescheduled'].includes(appointmentStatusKey(b.status)) && appointmentDateKey(b.appointment_date) >= manilaToday;
      if (aUpcoming !== bUpcoming) return aUpcoming ? -1 : 1;
      const dateOrder = String(a.appointment_date || '').localeCompare(String(b.appointment_date || ''));
      if (aUpcoming && dateOrder) return dateOrder;
      if (aUpcoming) {
        const timeOrder = patientSlotMinutes(a.time_slot) - patientSlotMinutes(b.time_slot);
        if (timeOrder) return timeOrder;
      } else {
        if (dateOrder) return -dateOrder;
        const timeOrder = patientSlotMinutes(b.time_slot) - patientSlotMinutes(a.time_slot);
        if (timeOrder) return timeOrder;
      }
      const aStatus = appointmentStatusKey(a.status);
      const bStatus = appointmentStatusKey(b.status);
      const statusOrder = (patientStatusOrder[aStatus] ?? 4) - (patientStatusOrder[bStatus] ?? 4);
      if (statusOrder) return statusOrder;
      return -dateOrder;
    });
    const followupAppointments = appts.filter((appointment) =>
      appointment.visit_type || appointment.source_record_id || appointment.source_appointment_id
    );
    const upcomingFollowups = followupAppointments.filter((appointment) =>
      appointmentDateKey(appointment.appointment_date) >= manilaToday
      && !['Completed', 'Cancelled', 'No-show'].includes(appointment.status)
    );
    const pastFollowups = followupAppointments.filter((appointment) => !upcomingFollowups.includes(appointment));
    const renderFollowupRows = (items, emptyMessage) => items.length
      ? items.map((appointment) => '<tr data-focus-key="appointment-' + Number(appointment.id) + '">' +
        '<td>' + escapeHtml(patientDateTime(appointment.appointment_date, appointment.time_slot)) + '</td>' +
        '<td>' + escapeHtml(appointment.dentist_name || '—') + '</td>' +
        '<td>' + escapeHtml(appointment.visit_type || appointment.service_name || 'Follow-up visit') + '</td>' +
        '<td>' + statusBadge(appointment.status || 'Pending') + '</td>' +
        '</tr>').join('')
      : '<tr><td colspan="4" class="empty-cell">' + escapeHtml(emptyMessage) + '</td></tr>';
    const upcomingFollowupsBody = document.getElementById('patient-followups-upcoming');
    const pastFollowupsBody = document.getElementById('patient-followups-past');
    if (upcomingFollowupsBody) upcomingFollowupsBody.innerHTML = renderFollowupRows(upcomingFollowups, 'No upcoming follow-up checkups.');
    if (pastFollowupsBody) pastFollowupsBody.innerHTML = renderFollowupRows(pastFollowups, 'No past follow-up checkups.');
    patientAppointmentsForFilter = appts;
    renderPatientAppointmentTable();
    await recordsReady;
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
    const params = new URLSearchParams({ ...adminApptPager.params(), sort: adminApptSort.key, dir: adminApptSort.dir });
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
      adminApptPager.reset();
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
      adminApptPager.reset();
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
    if (focus?.found) adminApptPager.setPage(focus.page);
    const appts = res.data || [];
    const pagination = res.pagination || res.meta?.pagination || null;
    const visibleAppointments = appts;
    if (el.adminAppointmentsTbody) {
      if (visibleAppointments.length === 0) {
        const emptyMessage = adminAppointmentFiltersActive() ? 'No appointments match these filters.' : 'No appointments found.';
        el.adminAppointmentsTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">' + emptyMessage + '</td></tr>';
      } else {
        const role = getRole();
        // Colored text links (no border/background); same data-action hooks,
        // so the existing click handler and confirmation dialogs are unchanged.
        const actionLink = (a, action, label, tone) =>
          '<button type="button" class="action-link action-link--' + tone + '" data-id="' + Number(a.id) + '" data-action="' + action + '" aria-label="' + label + ' appointment">' + label + '</button>';
        const rowBase = adminApptPager.offset();
        el.adminAppointmentsTbody.innerHTML = visibleAppointments.map((a, index) => {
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
            '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
            '<td>' + escapeHtml(formatClinicDateTime(a.appointment_date, a.time_slot)) + '</td>' +
            '<td>' + (a.patient_id ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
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
    adminApptPager.update(pagination, appts.length);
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
    adminApptPager.reset();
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
    await Promise.all([renderAdminAppointments(), openPaymentReceipt(appointmentId)]);
  });

  document.getElementById('patient-records-tbody')?.addEventListener('click', (event) => {
    const detailsButton = event.target.closest('[data-patient-record-details]');
    if (detailsButton) {
      const id = Number(detailsButton.dataset.patientRecordDetails);
      if (id > 0) showClinicalRecordDetails(id, { formatDate: (value) => patientDateTime(value) });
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
      '<td>' + (a.patient_id ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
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
      await Promise.all([renderPatientAppointments(), refreshNotifications()]);
    } else {
      showToast(res.message || 'Failed to cancel.', 'error');
      restoreButton();
    }
  }

  async function rescheduleApt(id, currentDate) {
    const draftKey = rescheduleModalKey(getPatientId?.());
    try {
      if (draftKey) sessionStorage.setItem(draftKey, JSON.stringify({ id: Number(id), date: String(currentDate || '') }));
    } catch { /* modal recovery is best effort when storage is disabled */ }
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
            // Saved: close the dialog now and refresh the lists behind it.
            renderPatientAppointments();
            refreshNotifications();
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

  function resumeRescheduleApt() {
    try {
      const draftKey = rescheduleModalKey(getPatientId?.());
      const saved = draftKey ? JSON.parse(sessionStorage.getItem(draftKey) || 'null') : null;
      const id = Number(saved?.id);
      if (!Number.isSafeInteger(id) || id <= 0) return false;
      rescheduleApt(id, String(saved?.date || ''));
      return true;
    } catch {
      clearRescheduleModalDraft(getPatientId?.());
      return false;
    }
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
    resumeRescheduleApt,
  };
}
