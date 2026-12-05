// scripts/modules/booking.js - patient booking form: summary, steps, slots, submit.
import { api, showToast, confirmModal, escapeHtml, t } from '../portal-context.js?v=3';

const SLOT_REASONS = { booked: 'Booked', passed: 'Unavailable', closed: 'Closed', off: 'Outside hours' };
const WEEKDAY_JS = { 0: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 }; // Date.getDay() → ISO 1-7

/**
 * @param {{
 *   getServiceCatalog: () => Array<{id:any, service_name?:string, price?:any, duration_minutes?:any, is_active?:any}>,
 *   onBooked: () => Promise<void>,
 *   getSelectedDentistWeekdays?: () => number[]|null,
 * }} deps
 */
export function createBooking({ getServiceCatalog, onBooked, getSelectedDentistWeekdays }) {
  const bookTimeSelect = document.getElementById('book-time');
  let bookingSlotsRequestId = 0;

  function updateBookingSteps(fields) {
    const steps = document.querySelectorAll('.booking-steps .booking-step');
    if (!steps.length) return;
    const step1 = Boolean(fields.service && fields.dentist);
    const step2 = Boolean(step1 && fields.date && fields.time);
    const active = !step1 ? 1 : (!step2 ? 2 : 3);
    steps.forEach((step) => {
      const n = Number(step.getAttribute('data-booking-step')) || 1;
      step.classList.toggle('is-active', n === active);
      step.classList.toggle('is-done', n < active || (n === 3 && step2));
    });
  }

  function updateBookingSummary() {
    const serviceSelect = document.getElementById('book-service');
    const dentistSelect = document.getElementById('book-dentist');
    const dateInput = document.getElementById('book-date');
    const timeSelect = document.getElementById('book-time');
    const serviceCatalog = getServiceCatalog();
    const service = serviceCatalog.find((item) => String(item.id) === serviceSelect?.value);
    const setText = (id, value) => {
      const node = document.getElementById(id);
      if (node) node.textContent = value || 'Select in the form';
    };
    setText('booking-summary-service', service?.service_name || 'Select in the form');
    const price = service ? Number(service.price) : NaN;
    setText('booking-summary-price', Number.isFinite(price) ? '₱' + price.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : 'Shown after service selection');
    const minutes = Number(service?.duration_minutes);
    setText('booking-summary-duration', Number.isFinite(minutes) && minutes > 0 ? minutes + ' minutes' : 'Shown after service selection');
    setText('booking-summary-dentist', dentistSelect?.selectedOptions[0]?.value ? dentistSelect.selectedOptions[0].text : 'Select in the form');
    setText('booking-summary-date', dateInput?.value || 'Select in the form');
    setText('booking-summary-time', timeSelect?.value || 'Select in the form');
    updateBookingSteps({ service: serviceSelect?.value, dentist: dentistSelect?.value, date: dateInput?.value, time: timeSelect?.value });
  }

  /**
   * Disable calendar days the selected dentist does not work.
   * HTML date inputs can't gray individual days natively; we validate on
   * change and clear invalid selections with a clear message.
   */
  function validateDateForDentist(dateValue) {
    const dateError = document.getElementById('book-date-error');
    if (dateError) dateError.textContent = '';
    if (!dateValue) return true;
    const allowed = typeof getSelectedDentistWeekdays === 'function'
      ? getSelectedDentistWeekdays()
      : null;
    if (allowed === null || !Array.isArray(allowed)) return true; // default/clinic schedule
    if (allowed.length === 0) {
      if (dateError) dateError.textContent = 'This dentist is currently unavailable.';
      return false;
    }
    const d = new Date(dateValue + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return true;
    const isoDay = WEEKDAY_JS[d.getDay()];
    if (!allowed.includes(isoDay)) {
      if (dateError) {
        dateError.textContent = 'This dentist does not work on that day of the week. Choose another date.';
      }
      return false;
    }
    return true;
  }

  function renderTimeOptions(slots) {
    if (!bookTimeSelect) return;
    const previous = bookTimeSelect.value;
    bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('-- Choose Time --')) + '</option>' +
      slots.map((s) => '<option value="' + escapeHtml(s.time) + '"' + (s.available ? '' : ' disabled') + '>' +
        escapeHtml(s.available ? s.time : s.time + ' — ' + t(SLOT_REASONS[s.reason] || 'Unavailable')) + '</option>').join('');
    const keep = Array.from(bookTimeSelect.options).find((o) => o.value === previous && !o.disabled);
    bookTimeSelect.value = keep ? previous : '';
  }

  async function refreshBookingSlots() {
    const dateInput = document.getElementById('book-date');
    const dentistSelect = document.getElementById('book-dentist');
    const dateError = document.getElementById('book-date-error');
    if (!dateInput || !dentistSelect || !bookTimeSelect) return;
    if (dateError) dateError.textContent = '';
    const date = dateInput.value;
    const dentistValue = dentistSelect.value;
    const serviceSelect = document.getElementById('book-service');
    const serviceId = serviceSelect?.value || '';
    const dentistId = Number(dentistValue);
    const requestId = ++bookingSlotsRequestId;

    if (date && !validateDateForDentist(date)) {
      bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Choose a valid date for this dentist.')) + '</option>';
      bookTimeSelect.disabled = true;
      updateBookingSummary();
      return;
    }

    if (!date || !dentistId || !serviceId) {
      bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Choose a date and dentist to see available times.')) + '</option>';
      bookTimeSelect.disabled = true;
      updateBookingSummary();
      return;
    }
    bookTimeSelect.disabled = true;
    bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Loading available times…')) + '</option>';
    try {
      const res = await api.get('appointments/slots.php?date=' + encodeURIComponent(date) + '&dentist_id=' + encodeURIComponent(dentistId) + '&service_id=' + encodeURIComponent(serviceId));
      if (requestId !== bookingSlotsRequestId || dateInput.value !== date || dentistSelect.value !== dentistValue || serviceSelect?.value !== serviceId) return;
      if (!res.success || !res.data || !Array.isArray(res.data.slots)) {
        bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Could not load times. Please try another date or dentist.')) + '</option>';
        bookTimeSelect.disabled = true;
        updateBookingSummary();
        return;
      }
      renderTimeOptions(res.data.slots);
      const hasAvailableSlot = res.data.slots.some((slot) => slot.available);
      bookTimeSelect.disabled = !hasAvailableSlot;
      if (!hasAvailableSlot && bookTimeSelect.options[0]) {
        bookTimeSelect.options[0].textContent = t('No slots available. Choose another date or dentist.');
      }
      updateBookingSummary();
    } catch (error) {
      if (requestId !== bookingSlotsRequestId || dateInput.value !== date || dentistSelect.value !== dentistValue) return;
      bookTimeSelect.innerHTML = '<option value="">' + escapeHtml(t('Could not load times. Please try again or choose another date or dentist.')) + '</option>';
      bookTimeSelect.disabled = true;
      updateBookingSummary();
    }
  }

  function bindBookingForm() {
    const form = document.getElementById('booking-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const serviceId = document.getElementById('book-service').value;
        const dentistId = Number(document.getElementById('book-dentist').value);
        const date = document.getElementById('book-date').value;
        const time = document.getElementById('book-time').value;
        const notes = document.getElementById('book-notes').value;
        if (!serviceId || !dentistId || !date || !time) {
          showToast('Please choose a service, dentist, date, and time slot.', 'error');
          return;
        }
        if (!validateDateForDentist(date)) {
          showToast('Choose a date this dentist works.', 'error');
          return;
        }
        const svcText = document.getElementById('book-service').selectedOptions[0]?.text || 'service';
        const confirmed = await confirmModal({ title: 'Confirm Appointment', message: 'Book ' + svcText + ' on ' + date + ' at ' + time + '?' });
        if (!confirmed) return;
        const res = await api.post('appointments/book.php', {
          service_id: parseInt(serviceId),
          dentist_id: dentistId,
          appointment_date: date,
          time_slot: time,
          notes,
        });
        if (res.success) {
          showToast('Appointment booked successfully!');
          form.reset();
          refreshBookingSlots();
          await onBooked();
        } else {
          showToast(res.message || 'Booking failed.', 'error');
          refreshBookingSlots();
        }
      });
    }

    const dateInput = document.getElementById('book-date');
    if (dateInput) {
      const n = new Date();
      dateInput.min = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
    }
    ['book-service', 'book-dentist', 'book-date', 'book-time'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', updateBookingSummary);
    });
    ['book-date', 'book-dentist', 'book-service'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', refreshBookingSlots);
    });
    updateBookingSummary();
  }

  bindBookingForm();

  return { updateBookingSummary, refreshBookingSlots, validateDateForDentist };
}
