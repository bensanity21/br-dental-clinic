// Short-lived booking intent carried through guest authentication. The browser
// storage copy is a convenience; an encrypted PHP session copy is the fallback.
export const PENDING_BOOKING_KEY = 'br-dental-clinic-pending-booking';
export const GUEST_BOOKING_DRAFT_KEY = 'br-dental-clinic-guest-booking-draft';
export const PATIENT_BOOKING_FORM_DRAFT_KEY = 'br-dental-clinic-patient-booking-form-draft';
const PENDING_TTL_MS = 30 * 60 * 1000;
const isValidTimeSlot = (value) => /^(?:(?:[01]\d|2[0-3]):[0-5]\d|(?:0?[1-9]|1[0-2]):[0-5]\d\s?(?:AM|PM))$/i.test(value);

function normalizeSelection(selection) {
  const serviceId = Number(selection?.service_id);
  const dentistId = Number(selection?.dentist_id);
  const date = String(selection?.appointment_date || '');
  const time = String(selection?.time_slot || '').trim();
  const paymentMethodRaw = String(selection?.payment_method || 'Cash');
  const paymentMethod = paymentMethodRaw === 'E-Cash' ? 'E-Wallet' : paymentMethodRaw;
  const countryCode = String(selection?.payment_country_code || '');
  const mobileNumber = String(selection?.payment_mobile_number || '').replace(/[\s()-]/g, '');
  const dateValue = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00') : null;
  const normalizedDate = dateValue && !Number.isNaN(dateValue.getTime())
    ? [dateValue.getFullYear(), String(dateValue.getMonth() + 1).padStart(2, '0'), String(dateValue.getDate()).padStart(2, '0')].join('-')
    : '';
  if (!Number.isInteger(serviceId) || serviceId < 1 || !Number.isInteger(dentistId) || dentistId < 1
    || !normalizedDate || normalizedDate !== date || !isValidTimeSlot(time)
    || !['Cash', 'Card', 'E-Wallet', 'Bank Transfer'].includes(paymentMethod)
    || (paymentMethod === 'E-Wallet' && (!/^\+\d{1,3}$/.test(countryCode) || !/^\d{7,12}$/.test(mobileNumber)))) return null;
  return {
    service_id: serviceId,
    dentist_id: dentistId,
    appointment_date: date,
    time_slot: time,
    payment_method: paymentMethod,
    payment_country_code: paymentMethod === 'E-Wallet' ? countryCode : '',
    payment_mobile_number: paymentMethod === 'E-Wallet' ? mobileNumber : '',
    payment_acknowledged: selection?.payment_acknowledged === true,
  };
}

function getStorage() {
  try { return window.sessionStorage; } catch {
    try { return window.localStorage; } catch { return null; }
  }
}

function removePending() {
  for (const storage of [() => window.sessionStorage, () => window.localStorage]) {
    try { storage().removeItem(PENDING_BOOKING_KEY); } catch { /* storage may be disabled */ }
  }
}

export function savePendingBooking(selection) {
  const normalized = normalizeSelection(selection);
  if (!normalized) return false;
  const value = JSON.stringify({ ...normalized, expires_at: Date.now() + PENDING_TTL_MS });
  for (const storage of [() => window.sessionStorage, () => window.localStorage]) {
    try { storage().setItem(PENDING_BOOKING_KEY, value); return true; } catch { /* try the next browser store */ }
  }
  return false;
}

/** Save to browser storage when possible and always try the encrypted session fallback. */
export async function persistPendingBooking(selection) {
  const normalized = normalizeSelection(selection);
  if (!normalized) return false;
  const savedLocally = savePendingBooking(normalized);
  try {
    let csrfToken = '';
    const sessionResponse = await fetch(new URL('./api/auth/me.php?optional=1', document.baseURI), {
      credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' },
    });
    if (sessionResponse.ok) {
      const sessionBody = await sessionResponse.json();
      csrfToken = String(sessionBody?.data?.csrf_token || '');
    }
    const response = await fetch(new URL('./api/booking-intent.php', document.baseURI), {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
      body: JSON.stringify(normalized),
    });
    const result = await response.json();
    if (response.ok && result?.success) return true;
  } catch { /* keep the local copy as a fallback when available */ }
  return savedLocally;
}

export function readPendingBooking() {
  for (const storage of [() => window.sessionStorage, () => window.localStorage]) {
    try {
      const raw = storage().getItem(PENDING_BOOKING_KEY);
      if (!raw) continue;
      const data = JSON.parse(raw);
      if (!data || Number(data.expires_at) <= Date.now()) { removePending(); return null; }
      return normalizeSelection(data);
    } catch { /* try the other store before giving up */ }
  }
  return null;
}

/** Retrieve the intent after authentication, including when browser storage is blocked. */
export async function readPendingBookingForFlow() {
  const local = readPendingBooking();
  if (local) return local;
  try {
    const response = await fetch(new URL('./api/booking-intent.php', document.baseURI), {
      credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' },
    });
    const result = await response.json();
    return response.ok && result?.success ? normalizeSelection(result?.data?.booking) : null;
  } catch { return null; }
}

export async function clearPendingBookingOnServer() {
  removePending();
  try {
    const sessionResponse = await fetch(new URL('./api/auth/me.php?optional=1', document.baseURI), {
      credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' },
    });
    const sessionBody = sessionResponse.ok ? await sessionResponse.json() : null;
    const csrfToken = sessionBody?.success ? String(sessionBody?.data?.csrf_token || '') : '';
    // Signed-in patients send their CSRF token; guests clear their own
    // session's choice with a same-origin JSON request, like the save.
    const response = await fetch(new URL('./api/booking-intent.php', document.baseURI), {
      // Sent as POST because some shared hosts refuse DELETE.
      method: 'POST', credentials: 'include', cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-HTTP-Method-Override': 'DELETE',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      },
      body: '{}',
    });
    return response.ok;
  } catch { return false; }
}

export function clearPendingBooking() { removePending(); }

export function clearGuestBookingDraft() {
  try { window.sessionStorage.removeItem(GUEST_BOOKING_DRAFT_KEY); } catch { /* storage may be disabled */ }
}

export function clearPatientBookingFormDraft() {
  try {
    const storage = window.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(PATIENT_BOOKING_FORM_DRAFT_KEY + ':')) storage.removeItem(key);
    }
  } catch { /* storage may be disabled */ }
}

export function patientBookingFormDraftKey(userId) {
  const id = Number(userId);
  return Number.isSafeInteger(id) && id > 0
    ? PATIENT_BOOKING_FORM_DRAFT_KEY + ':' + id
    : PATIENT_BOOKING_FORM_DRAFT_KEY + ':anonymous';
}

export function clearPatientBookingFormDraftForUser(userId) {
  try {
    const id = Number(userId);
    if (Number.isSafeInteger(id) && id > 0) window.sessionStorage.removeItem(patientBookingFormDraftKey(id));
  } catch { /* storage may be disabled */ }
}
