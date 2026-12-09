// scripts/modules/appointments.js - patient/admin appointment tables, cancel/reschedule.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=3';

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

  async function renderPatientAppointments(seedAppointment = null) {
    const res = await api.get('appointments/mine.php');
    if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
    const appts = res.data || [];
    if (seedAppointment?.id && !appts.some((appointment) => Number(appointment.id) === Number(seedAppointment.id))) {
      appts.unshift(seedAppointment);
    }
    if (el.patientAppointmentsTbody) {
      if (appts.length === 0) {
        el.patientAppointmentsTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">No appointments found.</td></tr>';
      } else {
        el.patientAppointmentsTbody.innerHTML = appts.map((a) => (
          '<tr>' +
          '<td>' + escapeHtml(a.appointment_date) + ' at ' + escapeHtml(a.time_slot) + '</td>' +
          '<td>' + escapeHtml(a.service_name || '') + '</td>' +
          '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
          '<td><span class="status-tag status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, '')) + '">' + escapeHtml(a.status || '') + '</span></td>' +
          '<td>' + (a.status === 'Pending' || a.status === 'Approved'
            ? '<button type="button" class="btn btn-sm btn-outline" data-patient-appointment-action="reschedule" data-appointment-id="' + Number(a.id) + '" data-appointment-date="' + escapeHtml(a.appointment_date) + '">Reschedule</button> ' +
              '<button type="button" class="btn btn-sm btn-outline" data-patient-appointment-action="cancel" data-appointment-id="' + Number(a.id) + '">Cancel</button>'
            : '-') + '</td>' +
          '</tr>'
        )).join('');
      }
    }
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

  async function renderAdminAppointments() {
    const res = await api.get('appointments/all.php?page=' + adminApptPage + '&limit=50');
    if (!res.success) { showToast('Failed to load appointments.', 'error'); return; }
    const appts = res.data || [];
    const pagination = res.pagination || res.meta?.pagination || null;
    const selectedStatus = el.adminAppointmentFilter?.value || 'ALL';
    const visibleAppointments = selectedStatus === 'ALL'
      ? appts
      : appts.filter((appointment) => String(appointment.status || '').toLowerCase() === selectedStatus.toLowerCase());
    if (el.adminAppointmentsTbody) {
      if (visibleAppointments.length === 0) {
        const emptyMessage = appts.length ? 'No appointments match this status.' : 'No appointments found.';
        el.adminAppointmentsTbody.innerHTML = '<tr><td colspan="6" class="empty-cell">' + emptyMessage + '</td></tr>';
      } else {
        const role = getRole();
        const iconButton = (a, action, label, icon, variant) =>
          '<button type="button" class="icon-action-button ' + variant + '" data-id="' + Number(a.id) + '" data-action="' + action + '" aria-label="' + label + ' appointment" title="' + label + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + icon + '</svg></button>';
        const checkIcon = '<path d="m5 12 4 4L19 6"></path>';
        const completeIcon = '<rect x="4" y="4" width="16" height="16" rx="2"></rect><path d="m8 12 2.5 2.5L16 9"></path>';
        const cancelIcon = '<path d="m6 6 12 12M18 6 6 18"></path>';
        const trashIcon = '<path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path>';
        const noShowIcon = '<circle cx="12" cy="8" r="4"></circle><path d="M4 21v-1a8 8 0 0 1 13.3-6"></path><path d="m16 19 5-5M21 19l-5-5"></path>';
        el.adminAppointmentsTbody.innerHTML = visibleAppointments.map((a) => {
          const statusClass = 'status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, ''));
          let actions;
          if (a.status === 'Pending') {
            actions = iconButton(a, 'approve', 'Approve', checkIcon, 'icon-action-success') +
                      iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
          } else if (a.status === 'Approved') {
            actions = iconButton(a, 'complete', 'Complete visit', completeIcon, 'icon-action-success') +
                      iconButton(a, 'no-show', 'Mark as no-show', noShowIcon, 'icon-action-neutral') +
                      iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
          } else if (a.status === 'Rescheduled') {
            actions = iconButton(a, 'approve', 'Approve', checkIcon, 'icon-action-success') +
                      iconButton(a, 'cancel', 'Cancel', cancelIcon, 'icon-action-neutral');
          } else {
            actions = '';
          }
          if (role === 'super-admin') actions += iconButton(a, 'archive', 'Delete', trashIcon, 'icon-action-danger');
          return (
            '<tr>' +
            '<td>' + escapeHtml(a.appointment_date) + ' (' + escapeHtml(a.time_slot) + ')</td>' +
            '<td>' + (role === 'super-admin' ? '<button type="button" class="text-link-button" data-patient-profile="' + Number(a.patient_id) + '">' + escapeHtml(a.patient_name || '') + '</button>' : escapeHtml(a.patient_name || '')) + '</td>' +
            '<td>' + escapeHtml(a.service_name || '') + '</td>' +
            '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
            '<td><span class="status-tag ' + statusClass + '">' + escapeHtml(a.status || '') + '</span></td>' +
            '<td>' + actions + '</td>' +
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
      '<td><span class="status-tag status-' + escapeHtml((a.status || 'Pending').toLowerCase().replace(/[^a-z-]/g, '')) + '">' + escapeHtml(a.status || '') + '</span></td>' +
      '</tr>'
    )).join('');
  }

  async function cancelApt(id) {
    const confirmed = await confirmModal({ title: 'Cancel Appointment', message: 'Are you sure you want to cancel this appointment?', danger: true });
    if (!confirmed) return;
    const cancelButton = document.querySelector('button[data-patient-appointment-action="cancel"][data-appointment-id="' + Number(id) + '"]');
    if (cancelButton) cancelButton.disabled = true;
    const res = await api.patch('appointments/status.php', { id, status: 'Cancelled' });
    if (res.success) {
      showToast('Appointment cancelled.');
      await renderPatientAppointments();
      await renderAdminAppointments();
      await renderAdminTodayAppointments();
      await refreshNotifications();
    } else {
      showToast(res.message || 'Failed to cancel.', 'error');
      if (cancelButton) cancelButton.disabled = false;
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
    renderAdminTodayAppointments,
    cancelApt,
    rescheduleApt,
  };
}
