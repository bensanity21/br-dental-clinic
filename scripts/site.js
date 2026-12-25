// scripts/site.js - Shared behaviour for the public website.
// Loads clinic details, services and dentists from the public API so the
// marketing pages never hardcode information that lives in the database.

import { api } from './api.js?v=17';
import { escapeHtml } from './escape.js';
import { readPendingBookingForFlow } from './booking-intent.js?v=8';
import { serviceImage } from './service-images.js?v=2';
import { isPatientVisibleService } from './service-visibility.js';

/** Escape a value before putting it in HTML (shared helper; public-site alias). */
export const esc = escapeHtml;

/** Price formatted as ₱1,500 */
export function peso(price) {
  const amount = Number(price);
  if (!Number.isFinite(amount)) return '₱0';
  return '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/** 45 -> "45 min", 90 -> "1 hr 30 min" */
export function duration(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m < 60) return m + ' min';
  const hours = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? hours + ' hr' : hours + ' hr ' + rest + ' min';
}

/** First letters of the first two name parts, for the dentist avatar. */
export function initials(name) {
  return String(name || '')
    .replace(/^Dr\.?\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
}

/**
 * Show public data at once, then refresh it. The last answer is kept for this
 * browser tab, so moving between pages does not wait for the server again.
 * paint(data, { changed, final }) runs with the saved copy first and always with
 * the fresh answer last; `changed` is false when nothing needs repainting.
 */
async function showThenRefresh(path, paint) {
  const key = 'br-dental-public:' + path;
  let saved = null;
  try { saved = sessionStorage.getItem(key); } catch { /* storage may be disabled */ }
  let data = null;
  try { data = saved ? JSON.parse(saved) : null; } catch { saved = null; }
  if (data) paint(data, { changed: true, final: false });

  const res = await api.get(path);
  if (!res.success || !res.data) {
    paint(data, { changed: !data, final: true });
    return;
  }
  const fresh = JSON.stringify(res.data);
  try { sessionStorage.setItem(key, fresh); } catch { /* storage may be disabled */ }
  paint(res.data, { changed: fresh !== saved, final: true });
}

/**
 * Fill every element tagged data-clinic="..." with live values from the API.
 * Falls back silently to whatever the HTML already contains. onReady also
 * receives the details (or null when they cannot be loaded).
 */
export function loadClinicInfo(onReady = null) {
  return showThenRefresh('settings/public.php', (details, { changed }) => {
    if (!changed) return;
    if (details) paintClinicInfo(details);
    onReady?.(details);
  });
}

function paintClinicInfo(d) {

  const setText = (selector, value) => {
    if (!value) return;
    document.querySelectorAll(selector).forEach((el) => { el.textContent = value; });
  };

  setText('[data-clinic="name"]', d.clinic_name);
  setText('[data-clinic="phone"]', d.phone_number);
  setText('[data-clinic="address"]', d.address);
  setText('[data-clinic="hours"]', d.operating_hours);
  setText('[data-clinic="hours-days"]', d.operating_days);

  document.querySelectorAll('[data-clinic="phone-link"]').forEach((el) => {
    el.textContent = d.phone_number || el.textContent;
    if (d.phone_number) el.setAttribute('href', 'tel:' + String(d.phone_number).replace(/[^0-9+]/g, ''));
  });
  document.querySelectorAll('[data-clinic="map-link"]').forEach((el) => {
    if (d.map_url) el.setAttribute('href', d.map_url);
  });
  // Keep the embedded map on the same address the clinic actually has.
  if (d.address) {
    document.querySelectorAll('[data-clinic="map-embed"]').forEach((el) => {
      el.setAttribute('src', 'https://www.google.com/maps?q=' + encodeURIComponent(d.address) + '&output=embed');
    });
  }
  // An address split over two lines: street then city.
  document.querySelectorAll('[data-clinic="address-block"]').forEach((el) => {
    const parts = String(d.address || '').split(',');
    const street = parts.slice(0, 2).join(',').trim();
    const rest = parts.slice(2).join(',').trim();
    if (street && rest) {
      el.replaceChildren(document.createTextNode(street), document.createElement('br'), document.createTextNode(rest));
    }
    else if (d.address) { el.textContent = d.address; }
  });
}

/** Image for a service, matching the patient/admin portal artwork. */
export { serviceImage };

/** Load the active services; see showThenRefresh() for how paint is called. */
export function loadServices(paint) {
  return showThenRefresh('services/list.php', (services, info) => paint((services || []).filter(isPatientVisibleService), info));
}

/** Load the dentist list; see showThenRefresh() for how paint is called. */
export function loadDentists(paint) {
  return showThenRefresh('dentists/list.php', (dentists, info) => paint(dentists || [], info));
}

/** Mobile navigation toggle, shared by every public page. */
export function initSiteNav() {
  const toggle = document.getElementById('site-nav-toggle');
  const links = document.getElementById('site-nav-links');
  if (!toggle || !links) return;

  toggle.addEventListener('click', () => {
    const open = links.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  // Close the menu after picking a destination.
  links.addEventListener('click', (event) => {
    if (event.target.closest('a')) {
      links.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
    }
  });
  // Escape closes it, for keyboard users.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && links.classList.contains('is-open')) {
      links.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.focus();
    }
  });
}

// Who is signed in decides where Book goes. The answer is requested when the
// pointer or keyboard reaches the button, so it is usually ready for the click.
const SESSION_CHECK_MS = 30000;
let sessionCheck = null;

function signedInRole() {
  if (!sessionCheck || Date.now() - sessionCheck.at > SESSION_CHECK_MS) {
    const check = { at: Date.now() };
    check.role = fetch(new URL('./api/auth/me.php?optional=1', document.baseURI).href, { credentials: 'include', cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => body?.data?.user?.role || '')
      .catch(() => {
        // Continue to the sign-in flow when the session cannot be checked.
        if (sessionCheck === check) sessionCheck = null;
        return '';
      });
    sessionCheck = check;
  }
  return sessionCheck.role;
}

/** Keep booking intent through sign-in while sending an active patient straight to booking. */
export function initBookingLinks() {
  document.querySelectorAll('[data-booking-link]').forEach((link) => {
    ['pointerenter', 'pointerdown', 'focus'].forEach((name) => link.addEventListener(name, signedInRole, { passive: true }));
    link.addEventListener('click', async (event) => {
      event.preventDefault();
      link.classList.add('is-waiting');
      window.addEventListener('pagehide', () => link.classList.remove('is-waiting'), { once: true });
      // A link may carry a chosen date/dentist/service (e.g. the dentists page
      // date picker); keep only those keys and pass them on to the booking form.
      const chosen = new URLSearchParams();
      const linkParams = new URL(link.getAttribute('href') || './book', document.baseURI).searchParams;
      ['date', 'dentist', 'service'].forEach((key) => {
        const value = linkParams.get(key);
        if (value && /^[0-9-]{1,10}$/.test(value)) chosen.set(key, value);
      });
      const chosenQuery = chosen.toString();
      try {
        const role = await signedInRole();
        if (role === 'patient') {
          // A fresh choice from the link wins over an older saved guest choice.
          const completeBooking = !chosenQuery && await readPendingBookingForFlow() ? '&complete_booking=1' : '';
          window.location.assign(new URL('./patient?view=book' + completeBooking + (chosenQuery ? '&' + chosenQuery : ''), document.baseURI).href);
          return;
        }
        if (role === 'super-admin') {
          window.location.assign(new URL('./admin', document.baseURI).href);
          return;
        }
      } catch { /* Continue to the sign-in flow when the session cannot be checked. */ }
      window.location.assign(new URL('./book' + (chosenQuery ? '?' + chosenQuery : ''), document.baseURI).href);
    });
  });
}

/** Redirect signed-in visitors straight to their portal. */
export async function redirectIfSignedIn() {
  try {
    const res = await fetch(new URL('./api/auth/me.php?optional=1', document.baseURI).href, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!res.ok) return;
    const body = await res.json();
    const role = body?.data?.user?.role;
    if (!role) return;
    const bookingIntent = new URLSearchParams(window.location.search).get('intent') === 'booking'
      || Boolean(await readPendingBookingForFlow());
    const page = role === 'super-admin' ? './admin' : (bookingIntent ? './patient?view=book&complete_booking=1' : './patient');
    window.location.replace(new URL(page, document.baseURI).href);
  } catch {
    // Not signed in, or the endpoint is unavailable: stay on the public site.
  }
}

/** Current year for the footer copyright. */
export function stampYear() {
  document.querySelectorAll('[data-year]').forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });
}
