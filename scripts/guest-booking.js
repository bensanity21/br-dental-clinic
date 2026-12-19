// Guest booking capture; the server only creates an appointment after patient sign-in.
import { api } from './api.js?v=15';
import { initSiteNav, initBookingLinks, loadClinicInfo, stampYear } from './site.js?v=17';
import { GUEST_BOOKING_DRAFT_KEY, readPendingBookingForFlow, persistPendingBooking, clearPendingBookingOnServer, clearGuestBookingDraft } from './booking-intent.js?v=7';
import { setButtonLoading } from './loading.js?v=1';
import { createBookingSteps } from './booking-steps.js?v=6';
import { enhancePaymentChoice } from './payment-choice.js?v=1';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo();

const form = document.getElementById('guest-booking-form');
const serviceSelect = document.getElementById('guest-book-service');
const dentistSelect = document.getElementById('guest-book-dentist');
const dateInput = document.getElementById('guest-book-date');
const timeSelect = document.getElementById('guest-book-time');
const status = document.getElementById('guest-book-status');
const authPanel = document.getElementById('guest-book-auth');
const paymentMethod = document.getElementById('guest-payment-method');
enhancePaymentChoice('guest-payment-method');
const ecashFields = document.getElementById('guest-ecash-fields');
const paymentCountry = document.getElementById('guest-payment-country');
const paymentMobile = document.getElementById('guest-payment-mobile');
let loadingSlots = false;
let submitting = false;
let requestSequence = 0;
// Step the user is on, saved with the draft so a refresh reopens it.
let currentStep = 0;
// No saving until the saved draft has been read back on page load.
let draftReady = false;

function readFormDraft() {
  try {
    const value = JSON.parse(sessionStorage.getItem(GUEST_BOOKING_DRAFT_KEY) || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

function saveFormDraft() {
  if (!form || !draftReady) return;
  const draft = {};
  form.querySelectorAll('input[id], select[id], textarea[id]').forEach((field) => {
    if (field.type === 'checkbox') draft[field.id] = field.checked;
    else draft[field.id] = field.value;
  });
  const hasValues = Object.entries(draft).some(([id, value]) => value === true
    || (typeof value === 'string' && value !== '' && !(id === 'guest-payment-method' && value === 'Cash') && id !== 'guest-payment-country'));
  // Nothing entered yet (or the booking was discarded): keep no draft.
  if (!hasValues && currentStep === 0) { clearGuestBookingDraft(); return; }
  draft.__step = currentStep;
  try { sessionStorage.setItem(GUEST_BOOKING_DRAFT_KEY, JSON.stringify(draft)); } catch { /* storage may be disabled */ }
}

function setFieldValue(field, value) {
  if (!field || value === undefined || value === null) return;
  if (field.type === 'checkbox') field.checked = value === true;
  else field.value = String(value);
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

form?.addEventListener('input', saveFormDraft);
form?.addEventListener('change', saveFormDraft);

function setStatus(message, isError = false) {
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('text-danger', isError);
}

function updatePaymentFields() {
  const needsEcash = ['E-Cash', 'E-Wallet'].includes(paymentMethod?.value || '');
  ecashFields?.classList.toggle('hidden', !needsEcash);
  if (paymentCountry) paymentCountry.disabled = !needsEcash;
  if (paymentMobile) { paymentMobile.disabled = !needsEcash; paymentMobile.required = needsEcash; }
}
paymentMethod?.addEventListener('change', updatePaymentFields);
updatePaymentFields();

function localDateToday() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

async function signedInRole() {
  try {
    const response = await fetch(new URL('./api/auth/me.php?optional=1', document.baseURI), { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return '';
    const body = await response.json();
    return body?.success ? String(body?.data?.user?.role || '') : '';
  } catch { return ''; }
}

function renderSlotOptions(slots, requestedTime = '') {
  timeSelect.replaceChildren(new Option('-- Choose an available time --', ''));
  const available = (slots || []).filter((slot) => slot.available);
  available.forEach((slot) => timeSelect.add(new Option(String(slot.time), String(slot.time))));
  timeSelect.disabled = available.length === 0;
  if (available.some((slot) => String(slot.time) === requestedTime)) timeSelect.value = requestedTime;
  if (!available.length) setStatus('No available time slots were found. Choose another date or dentist.', true);
}

async function refreshSlots() {
  const sequence = ++requestSequence;
  authPanel?.classList.add('hidden');
  const serviceId = serviceSelect.value;
  const dentistId = dentistSelect.value;
  const date = dateInput.value;
  if (!serviceId || !dentistId || !date) {
    renderSlotOptions([]);
    timeSelect.replaceChildren(new Option('Choose a service, dentist and date first', ''));
    timeSelect.disabled = true;
    setStatus('');
    return;
  }
  loadingSlots = true;
  timeSelect.disabled = true;
  timeSelect.replaceChildren(new Option('Checking availability…', ''));
  setStatus('Checking current availability…');
  const result = await api.get('appointments/slots.php?date=' + encodeURIComponent(date)
    + '&dentist_id=' + encodeURIComponent(dentistId)
    + '&service_id=' + encodeURIComponent(serviceId));
  if (sequence !== requestSequence) return;
  loadingSlots = false;
  if (!result.success || !Array.isArray(result.data?.slots)) {
    timeSelect.replaceChildren(new Option('Availability could not be loaded', ''));
    timeSelect.disabled = true;
    setStatus(result.message || 'Availability could not be loaded. Try again.', true);
    return;
  }
  renderSlotOptions(result.data.slots);
  if (result.data.slots.some((slot) => slot.available)) setStatus('Choose an available time. The clinic will confirm your request.');
}

async function loadChoices() {
  dateInput.min = localDateToday();
  const [servicesResult, dentistsResult] = await Promise.all([
    api.get('services/list.php'),
    api.get('dentists/list.php'),
  ]);
  const services = servicesResult.success && Array.isArray(servicesResult.data) ? servicesResult.data : [];
  const dentists = dentistsResult.success && Array.isArray(dentistsResult.data)
    ? dentistsResult.data.filter((dentist) => dentist.is_bookable !== false)
    : [];
  serviceSelect.replaceChildren(new Option('-- Choose a service --', ''));
  services.forEach((service) => serviceSelect.add(new Option(String(service.service_name || 'Service'), String(service.id))));
  dentistSelect.replaceChildren(new Option('-- Choose a dentist --', ''));
  dentists.forEach((dentist) => dentistSelect.add(new Option(String(dentist.full_name || 'Dentist'), String(dentist.id))));
  if (!services.length || !dentists.length) {
    setStatus('Booking choices are unavailable right now. Please call the clinic.', true);
  }

  const pending = await readPendingBookingForFlow();
  const draft = readFormDraft();
  draftReady = true;
  if (draft) {
    setFieldValue(serviceSelect, draft['guest-book-service']);
    setFieldValue(dentistSelect, draft['guest-book-dentist']);
    setFieldValue(dateInput, draft['guest-book-date']);
    setFieldValue(paymentMethod, draft['guest-payment-method']);
    setFieldValue(paymentCountry, draft['guest-payment-country']);
    setFieldValue(paymentMobile, draft['guest-payment-mobile']);
    setFieldValue(document.getElementById('guest-payment-ack'), draft['guest-payment-ack']);
  } else if (pending) {
    setFieldValue(serviceSelect, pending.service_id);
    setFieldValue(dentistSelect, pending.dentist_id);
    setFieldValue(dateInput, pending.appointment_date);
    setFieldValue(paymentMethod, pending.payment_method || 'Cash');
    setFieldValue(paymentCountry, pending.payment_country_code);
    setFieldValue(paymentMobile, pending.payment_mobile_number);
    setFieldValue(document.getElementById('guest-payment-ack'), pending.payment_acknowledged);
  }
  let timeGone = false;
  if (draft && dateInput.value && dateInput.value < localDateToday()) {
    // The saved date has passed since the draft was saved.
    timeGone = Boolean(draft['guest-book-time']);
    setFieldValue(dateInput, '');
  }
  if ((draft || pending) && serviceSelect.value && dentistSelect.value && dateInput.value) {
    await refreshSlots();
    const desiredTime = draft?.['guest-book-time'] || pending?.time_slot || '';
    if (draft && desiredTime && !Array.from(timeSelect.options).some((option) => option.value === desiredTime)) timeGone = true;
    if (Array.from(timeSelect.options).some((option) => option.value === desiredTime)) {
      timeSelect.value = desiredTime;
      timeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      if (pending && String(pending.service_id) === serviceSelect.value
        && String(pending.dentist_id) === dentistSelect.value
        && pending.appointment_date === dateInput.value && pending.time_slot === desiredTime) {
        authPanel?.classList.remove('hidden');
      }
    }
    saveFormDraft();
  }
  // Reopen the step the user was on before the refresh. If the saved date or
  // time is no longer available, go back to Step 2 and say why.
  if (draft && steps) {
    const savedStep = Math.max(0, Math.min(3, Number(draft.__step) || 0));
    const target = timeGone ? Math.min(savedStep, 1) : savedStep;
    if (target > 0 || timeGone) steps.showStep(target, { focus: false });
    if (timeGone) setStatus('Your saved date and time are no longer available. Please choose another date or time.', true);
    saveFormDraft();
  }

  const role = await signedInRole();
  if (role === 'patient') window.location.replace(new URL(pending ? './patient?view=book&complete_booking=1' : './patient?view=book', document.baseURI));
  else if (role && role !== 'patient') window.location.replace(new URL('./admin', document.baseURI));
}

['change', 'input'].forEach((eventName) => {
  serviceSelect.addEventListener(eventName, refreshSlots);
  dentistSelect.addEventListener(eventName, refreshSlots);
  dateInput.addEventListener(eventName, refreshSlots);
});
timeSelect.addEventListener('change', () => authPanel?.classList.add('hidden'));

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitting || loadingSlots) return;
  if (!form.reportValidity() || !serviceSelect.value || !dentistSelect.value || !dateInput.value || !timeSelect.value) {
    setStatus('Choose a service, dentist, date and available time before continuing.', true);
    return;
  }
  if (dateInput.value < localDateToday()) {
    setStatus('Choose a date that is today or later.', true);
    dateInput.focus();
    return;
  }

  submitting = true;
  const button = form.querySelector('[type="submit"]');
  const restoreButton = setButtonLoading(button, 'Checking availability…');
  try {
    const selected = {
      service_id: Number(serviceSelect.value),
      dentist_id: Number(dentistSelect.value),
      appointment_date: dateInput.value,
      time_slot: timeSelect.value,
      payment_method: paymentMethod?.value || 'Cash',
      payment_country_code: paymentCountry?.value || '',
      payment_mobile_number: paymentMobile?.value || '',
      payment_acknowledged: document.getElementById('guest-payment-ack')?.checked === true,
    };
    const result = await api.get('appointments/slots.php?date=' + encodeURIComponent(selected.appointment_date)
      + '&dentist_id=' + encodeURIComponent(selected.dentist_id)
      + '&service_id=' + encodeURIComponent(selected.service_id));
    const slot = result.success && Array.isArray(result.data?.slots)
      ? result.data.slots.find((item) => String(item.time) === selected.time_slot)
      : null;
    if (!slot?.available) {
      await refreshSlots();
      setStatus('That time is no longer available. Choose another time.', true);
      return;
    }
    const role = await signedInRole();
    if (role && role !== 'patient') {
      setStatus('Only a patient account can submit an appointment request.', true);
      return;
    }
    if (!await persistPendingBooking(selected)) {
      setStatus('We could not preserve your appointment choice. Please retry, or sign in first and choose the time again.', true);
      return;
    }
    if (role === 'patient') {
      window.location.assign(new URL('./patient?view=book&complete_booking=1', document.baseURI));
      return;
    }
    setStatus('Your time is currently available. Sign in or create an account to submit the request.');
    authPanel?.classList.remove('hidden');
    authPanel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } finally {
    submitting = false;
    restoreButton();
  }
});

loadChoices();

// ---------------------------------------------------------------------------
// Step-by-step presentation (scripts/booking-steps.js). The form above keeps
// all of its own logic; this only adds steps, cards, calendar and chips.
const savedDraft = readFormDraft();
const prefill = Object.fromEntries(['date', 'dentist', 'service']
  .map((key) => [key, new URLSearchParams(window.location.search).get(key) || ''])
  .filter(([key, value]) => /^[0-9-]{1,10}$/.test(value)
    && !(savedDraft && Object.prototype.hasOwnProperty.call(savedDraft, {
      date: 'guest-book-date', dentist: 'guest-book-dentist', service: 'guest-book-service',
    }[key]))));

const steps = createBookingSteps({
  form,
  serviceId: 'guest-book-service',
  dentistId: 'guest-book-dentist',
  dateId: 'guest-book-date',
  timeId: 'guest-book-time',
  paymentId: 'guest-payment-method',
  summary: document.getElementById('guest-booking-summary'),
  prefill,
  onStepChange: (step) => { currentStep = step; saveFormDraft(); },
  onClose: () => {
    const cameFromSite = document.referrer && new URL(document.referrer).origin === window.location.origin
      && !/\/book(\.html)?(\?|$)/.test(new URL(document.referrer).pathname);
    if (cameFromSite) window.history.back();
    else window.location.assign(new URL('./', document.baseURI).href);
  },
  onDiscard: () => {
    authPanel?.classList.add('hidden');
    setStatus('');
  },
});

// Discarding the booking (close/Escape -> Discard resets the form) also forgets
// a choice that was already saved for sign-in.
form?.addEventListener('reset', () => {
  clearGuestBookingDraft();
  clearPendingBookingOnServer();
});

// The existing "choice saved" panel is this page's success screen.
if (steps && authPanel) {
  const heading = authPanel.querySelector('h2')?.textContent.trim();
  const message = authPanel.querySelector('p')?.textContent.trim();
  const sync = () => {
    if (authPanel.classList.contains('hidden')) { steps.hideSuccess(); return; }
    steps.showSuccess({
      title: heading,
      message,
      actions: [
        { label: 'Sign in', href: 'login?intent=booking', primary: true },
        { label: 'Create an account', href: 'signup?intent=booking' },
        { label: 'Change my choice', onClick: () => { authPanel.classList.add('hidden'); steps.showStep(3); } },
      ],
    });
  };
  new MutationObserver(sync).observe(authPanel, { attributes: true, attributeFilter: ['class'] });
  sync();
}
