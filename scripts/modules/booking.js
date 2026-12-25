// scripts/modules/booking.js - patient booking form: summary, steps, slots, submit.
import { showToast, confirmModal, escapeHtml, t } from '../portal-context.js?v=9';
import { api } from '../api.js?v=17';
import { readPendingBookingForFlow, clearPendingBooking, clearPendingBookingOnServer, clearGuestBookingDraft, clearPatientBookingFormDraftForUser } from '../booking-intent.js?v=8';
import { setButtonLoading } from '../loading.js?v=3';
import { enhancePaymentChoice } from '../payment-choice.js?v=1';

const SLOT_REASONS = { booked: 'Booked', passed: 'Unavailable', closed: 'Closed', off: 'Outside hours' };
const WEEKDAY_JS = { 0: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 }; // Date.getDay() → ISO 1-7

/**
 * @param {{
 *   getServiceCatalog: () => Array<{id:any, service_name?:string, price?:any, duration_minutes?:any, is_active?:any}>,
 *   onBooked: () => Promise<void>,
 *   getSelectedDentistWeekdays?: () => number[]|null,
 *   getPatientId?: () => number,
 * }} deps
 */
export function createBooking({ getServiceCatalog, onBooked, getSelectedDentistWeekdays, getPatientId }) {
  const bookTimeSelect = document.getElementById('book-time');
  const paymentMethodSelect = document.getElementById('book-payment-method');
  enhancePaymentChoice('book-payment-method');
  const paymentCountrySelect = document.getElementById('book-payment-country');
  const paymentMobileInput = document.getElementById('book-payment-mobile');
  let bookingSlotsRequestId = 0;
  let bookingSubmitting = false;
  let completingPendingBooking = false;

  function updatePaymentFields() {
    const needsEcash = ['E-Cash', 'E-Wallet'].includes(paymentMethodSelect?.value || '');
    document.getElementById('book-ecash-fields')?.classList.toggle('hidden', !needsEcash);
    if (paymentCountrySelect) paymentCountrySelect.disabled = !needsEcash;
    if (paymentMobileInput) { paymentMobileInput.disabled = !needsEcash; paymentMobileInput.required = needsEcash; }
    const summary = document.getElementById('booking-summary-payment');
    if (summary) summary.textContent = needsEcash ? 'E-wallet · preferred method' : (paymentMethodSelect?.selectedOptions?.[0]?.textContent || 'Cash at the clinic') + ' · preferred method';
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

  async function completePendingGuestBooking() {
    if (completingPendingBooking || bookingSubmitting) return;
    // Submit at most once: a refresh of this page must never send it again.
    const url = new URL(location.href);
    if (url.searchParams.has('complete_booking')) {
      url.searchParams.delete('complete_booking');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
    const pending = await readPendingBookingForFlow();
    if (!pending) {
      showToast('Your saved booking choice has expired. Please choose a time again.', 'error');
      return;
    }
    completingPendingBooking = true;

    const form = document.getElementById('booking-form');
    const serviceSelect = document.getElementById('book-service');
    const dentistSelect = document.getElementById('book-dentist');
    const dateInput = document.getElementById('book-date');
    const timeSelect = document.getElementById('book-time');
    if (serviceSelect) serviceSelect.value = String(pending.service_id);
    if (dentistSelect) dentistSelect.value = String(pending.dentist_id);
    if (dateInput) dateInput.value = pending.appointment_date;
    await refreshBookingSlots();

    const availability = await api.get('appointments/slots.php?date=' + encodeURIComponent(pending.appointment_date)
      + '&dentist_id=' + encodeURIComponent(pending.dentist_id)
      + '&service_id=' + encodeURIComponent(pending.service_id));
    const slot = availability.success && Array.isArray(availability.data?.slots)
      ? availability.data.slots.find((item) => String(item.time) === pending.time_slot)
      : null;
    if (!slot?.available) {
      clearPendingBooking();
      await clearPendingBookingOnServer();
      if (timeSelect) timeSelect.value = '';
      showToast('That time is no longer available. Your choices are saved in the booking form; please select another time.', 'error');
      completingPendingBooking = false;
      return;
    }

    if (timeSelect) timeSelect.value = pending.time_slot;
    if (paymentMethodSelect) paymentMethodSelect.value = pending.payment_method || 'Cash';
    if (paymentCountrySelect && pending.payment_country_code) paymentCountrySelect.value = pending.payment_country_code;
    if (paymentMobileInput && pending.payment_mobile_number) paymentMobileInput.value = pending.payment_mobile_number;
    const paymentAcknowledgement = document.getElementById('book-payment-ack');
    if (paymentAcknowledgement) paymentAcknowledgement.checked = pending.payment_acknowledged === true;
    updatePaymentFields();
    if (paymentMethodSelect?.value === 'E-Wallet' && !/^\d{10}$/.test(paymentMobileInput?.value || '')) {
      showToast('Enter exactly 10 digits for the E-Wallet mobile number before submitting.', 'error');
      completingPendingBooking = false;
      return;
    }
    if (pending.payment_acknowledged !== true) {
      showToast('Review and accept the payment preference notice before submitting your appointment.', 'error');
      completingPendingBooking = false;
      return;
    }
    bookingSubmitting = true;
    const submitButton = form?.querySelector('[type="submit"]');
    const restoreButton = setButtonLoading(submitButton, 'Completing booking…');
    form?.setAttribute('aria-busy', 'true');
    try {
      const result = await api.post('appointments/book.php', {
        service_id: pending.service_id,
        dentist_id: pending.dentist_id,
        appointment_date: pending.appointment_date,
        time_slot: pending.time_slot,
        notes: '',
        payment_method: pending.payment_method || 'Cash',
        payment_country_code: pending.payment_country_code || '',
        payment_mobile_number: pending.payment_mobile_number || '',
      });
      if (result.success) {
        clearPendingBooking();
        clearGuestBookingDraft();
        clearPatientBookingFormDraftForUser(getPatientId?.());
        showToast('Your appointment request was submitted successfully.');
        await onBooked(result.data);
      } else {
        // The choices stay filled in the form; the saved choice is dropped so
        // nothing retries by itself. The patient can press Submit again.
        clearPendingBooking();
        await clearPendingBookingOnServer();
        showToast(result.message || 'The appointment could not be completed. Review the saved choices and try again.', 'error');
      }
    } catch (error) {
      clearPendingBooking();
      await clearPendingBookingOnServer();
      console.error('Completing the saved booking failed:', error);
      showToast('The appointment could not be completed. Review the saved choices and try again.', 'error');
    } finally {
      bookingSubmitting = false;
      completingPendingBooking = false;
      restoreButton();
      form?.removeAttribute('aria-busy');
    }
  }

  function bindBookingForm() {
    const form = document.getElementById('booking-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (bookingSubmitting) return;
        const serviceId = document.getElementById('book-service').value;
        const dentistId = Number(document.getElementById('book-dentist').value);
        const date = document.getElementById('book-date').value;
        const time = document.getElementById('book-time').value;
        const notes = document.getElementById('book-notes').value;
        const payment = {
          payment_method: document.getElementById('book-payment-method')?.value || 'Cash',
          payment_country_code: document.getElementById('book-payment-country')?.value || '',
          payment_mobile_number: document.getElementById('book-payment-mobile')?.value || '',
        };
        if (!form.reportValidity()) return;
        if (!serviceId || !dentistId || !date || !time) {
          showToast('Please choose a service, dentist, date, and time slot.', 'error');
          return;
        }
        if (!validateDateForDentist(date)) {
          showToast('Choose a date this dentist works.', 'error');
          return;
        }
        const svcText = document.getElementById('book-service').selectedOptions[0]?.text || 'service';
        bookingSubmitting = true;
        const submitButton = form.querySelector('[type="submit"]');
        const restoreButton = setButtonLoading(submitButton, 'Submitting booking…');
        form.setAttribute('aria-busy', 'true');
        try {
          const paymentLabel = payment.payment_method + ' preferred (not yet recorded as received)';
          const confirmed = await confirmModal({ title: 'Confirm Appointment', message: 'Request ' + svcText + ' on ' + date + ' at ' + time + ' with ' + paymentLabel + '?' });
          if (!confirmed) return;
          const res = await api.post('appointments/book.php', {
            service_id: parseInt(serviceId),
            dentist_id: dentistId,
            appointment_date: date,
            time_slot: time,
            notes,
            ...payment,
          });
          if (res.success) {
            // Booked: show it now while the saved choice is cleared.
            const cleared = clearPendingBookingOnServer();
            clearGuestBookingDraft();
            clearPatientBookingFormDraftForUser(getPatientId?.());
            showToast('Appointment booked successfully!');
            form.reset();
            updatePaymentFields();
            await onBooked(res.data);
            await Promise.all([cleared, refreshBookingSlots()]);
          } else {
            showToast(res.message || 'Booking failed.', 'error');
            await refreshBookingSlots();
          }
        } catch (error) {
          console.error('Booking submission failed:', error);
          showToast('Booking could not be completed. Please try again.', 'error');
        } finally {
          bookingSubmitting = false;
          restoreButton();
          form.removeAttribute('aria-busy');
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
    paymentMethodSelect?.addEventListener('change', updatePaymentFields);
    paymentMobileInput?.addEventListener('input', () => {
      const digits = paymentMobileInput.value.replace(/\D/g, '').slice(0, 10);
      if (paymentMobileInput.value !== digits) paymentMobileInput.value = digits;
      paymentMobileInput.setCustomValidity('');
    });
    updatePaymentFields();
    ['book-date', 'book-dentist', 'book-service'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', refreshBookingSlots);
    });
    updateBookingSummary();
  }

  bindBookingForm();

  return { updateBookingSummary, refreshBookingSlots, validateDateForDentist, completePendingGuestBooking };
}
