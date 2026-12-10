// scripts/modules/dashboard.js - admin KPI dashboard, patient table, profile modal.
import { api, showToast, openModal, confirmModal, escapeHtml } from '../portal-context.js?v=6';

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   getRole: () => string,
 * }} deps
 */
export function createDashboard({ el, getRole }) {
  async function renderDashboardIfRoleAdminOrDoctor() {
    const role = getRole();
    if (role !== 'super-admin') return;
    const res = await api.get('dashboard/stats.php');
    if (!res.success) return;
    const k = res.data;
    if (el.kpiTotalPatients) el.kpiTotalPatients.textContent = k.total_patients ?? 0;
    if (el.kpiTodayAppointments) el.kpiTodayAppointments.textContent = k.today_appointments ?? 0;
    if (el.kpiActiveDentists) el.kpiActiveDentists.textContent = k.active_dentists ?? 0;
    if (el.kpiPendingRequests) el.kpiPendingRequests.textContent = k.pending_requests ?? 0;
    const dentistSub = document.getElementById('kpi-active-dentists-sub');
    if (dentistSub) {
      const count = Number(k.active_dentists) || 0;
      dentistSub.textContent = count === 1 ? '1 dentist on staff' : count + ' dentists on staff';
    }
  }

  async function renderAdminPatients() {
    let res = await api.get('users/list.php?role=patient&page=1&limit=200');
    if (!res.success) {
      if (el.adminPatientsTbody) {
        el.adminPatientsTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">' +
          escapeHtml(res.message || 'Failed to load patients.') + '</td></tr>';
      }
      showToast(res.message || 'Failed to load patients.', 'error');
      return;
    }
    const patients = [...(res.data || [])];
    const totalPages = Math.max(1, Number(res.pagination?.total_pages || res.meta?.pagination?.total_pages) || 1);
    for (let page = 2; page <= totalPages; page += 1) {
      res = await api.get('users/list.php?role=patient&page=' + page + '&limit=200');
      if (!res.success) {
        showToast(res.message || 'Could not load all patients.', 'error');
        return;
      }
      patients.push(...(res.data || []));
    }
    if (el.adminPatientsTbody) {
      const q = el.adminPatientsSearch ? el.adminPatientsSearch.value.toLowerCase() : '';
      const filtered = patients.filter((p) => p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
      if (filtered.length === 0) {
        const emptyMessage = q ? 'No patients found.' : 'No patients yet.';
        el.adminPatientsTbody.innerHTML = '<tr><td colspan="5" class="empty-cell">' + escapeHtml(emptyMessage) + '</td></tr>';
      } else {
        el.adminPatientsTbody.innerHTML = filtered.map((p) => (
          '<tr>' +
          '<td>' + escapeHtml(p.patient_code || String(Number(p.id))) + '</td>' +
          '<td><button type="button" class="text-link-button" data-patient-profile="' + Number(p.id) + '">' + escapeHtml(p.full_name) + '</button></td>' +
          '<td>' + escapeHtml(p.email) + '</td>' +
          '<td>' + escapeHtml(p.phone_number || '') + '</td>' +
          '<td>' + escapeHtml(p.created_at || '') + '</td>' +
          '</tr>'
        )).join('');
      }
    }
  }

  async function showPatientProfileModal(patientId) {
    const response = await api.get('users/patient-profile.php?id=' + encodeURIComponent(patientId));
    if (!response.success) { showToast(response.message || 'Could not load patient profile.', 'error'); return; }
    const profile = response.data || {};
    const display = (value) => value === null || value === undefined || String(value).trim() === '' ? 'Not provided' : String(value);
    const fields = [
      ['Patient ID', profile.patient_code || profile.id], ['Full name', profile.full_name], ['Email', profile.email], ['Phone', profile.phone_number],
      ['Emergency contact person', profile.emergency_contact], ['Emergency contact phone', profile.emergency_contact_phone], ['Address', profile.home_address],
      ['Date of birth', profile.date_of_birth], ['Registered', profile.created_at],
    ];
    const next = profile.next_appointment;
    const latest = profile.latest_record;
    const summary = [
      ['Completed appointments', Number(profile.completed_appointments) || 0],
      ['Next appointment', next ? [next.appointment_date, next.time_slot, next.service_name, next.status].filter(Boolean).join(' · ') : 'No upcoming appointment'],
      ['Most recent treatment', latest ? [latest.record_date, latest.treatment_procedure].filter(Boolean).join(' · ') : 'No dental record yet'],
      ['Active no-show strikes', Number(profile.active_no_show_strikes) || 0],
      ['Account access', profile.suspended_at ? 'Suspended pending clinic review' : 'Active'],
      ...(profile.suspension_reason ? [['Suspension reason', profile.suspension_reason]] : []),
    ];
    const list = (items) => '<dl class="patient-profile-modal-list">' + items.map(([label, value]) =>
      '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(display(value)) + '</dd></div>'
    ).join('') + '</dl>';
    const body = '<div class="patient-profile-modal-layout"><section class="patient-profile-modal-section"><h3>Profile details</h3>' + list(fields) + '</section>' +
      '<section class="patient-profile-modal-section"><h3>Visit summary</h3>' + list(summary) + '</section></div>';
    const buttons = [{ text: 'Close', class: 'btn-outline', value: false }];
    if (profile.suspended_at && getRole() === 'super-admin') buttons.push({ text: 'Restore patient access', class: 'btn-primary', value: 'restore-access' });
    if (!profile.archived_at && getRole() === 'super-admin') buttons.unshift({ text: 'Archive patient', class: 'btn-outline', danger: true, value: 'archive' });
    const action = await openModal('Patient Profile', body, buttons);
    if (action === 'archive') {
      const confirmed = await confirmModal({
        title: 'Archive patient?',
        message: 'Archive ' + (profile.full_name || 'this patient') + '? They will be signed out and can no longer sign in. All of their appointments, records and payments are kept, and you can restore them from Archived Records.',
        danger: true,
        confirmLabel: 'Archive patient',
      });
      if (!confirmed) return;
      const result = await api.del('users/delete.php', { id: Number(patientId), table: 'users' });
      if (!result.success) { showToast(result.message || 'Could not archive this patient.', 'error'); return; }
      showToast(result.message || 'Patient archived.');
      await renderAdminPatients();
      return;
    }
    if (action === 'restore-access') {
      const result = await api.patch('users/update.php', { id: Number(patientId), restore_access: true });
      if (!result.success) { showToast(result.message || 'Could not restore patient access.', 'error'); return; }
      showToast('Patient access restored.');
      await renderAdminPatients();
      await showPatientProfileModal(patientId);
    }
  }

  function bindDashboard() {
    const search = document.getElementById('admin-patient-search');
    if (search) search.addEventListener('input', renderAdminPatients);

    const profileTables = [el.adminPatientsTbody, el.adminAppointmentsTbody, el.adminTodayTbody].filter(Boolean);
    profileTables.forEach((table) => table.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-patient-profile]');
      if (!trigger) return;
      showPatientProfileModal(trigger.dataset.patientProfile);
    }));
  }

  return {
    renderDashboardIfRoleAdminOrDoctor,
    renderAdminPatients,
    showPatientProfileModal,
    bindDashboard,
  };
}
