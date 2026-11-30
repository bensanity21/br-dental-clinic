/** Bind the patient appointment action buttons without inline JavaScript. */
export function bindPatientAppointmentActions(tbody, { reschedule, cancel } = {}) {
  if (!tbody) return;

  tbody.addEventListener('click', (event) => {
    const button = event.target?.closest?.('button[data-patient-appointment-action]');
    if (!button) return;

    const appointmentId = Number(button.dataset.appointmentId);
    if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) return;

    if (button.dataset.patientAppointmentAction === 'reschedule' && typeof reschedule === 'function') {
      reschedule(appointmentId, button.dataset.appointmentDate || '');
    } else if (button.dataset.patientAppointmentAction === 'cancel' && typeof cancel === 'function') {
      cancel(appointmentId);
    }
  });
}
