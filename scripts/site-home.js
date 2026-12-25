// scripts/site-home.js - Landing page: live clinic details, the Clinic Hours
// card and a service preview.
import {
  esc, peso, duration, loadClinicInfo, loadServices, serviceImage,
  initSiteNav, initBookingLinks, stampYear,
} from './site.js?v=19';
import { renderAllClinicHours } from './clinic-hours.js?v=1';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo(renderAllClinicHours);

const grid = document.getElementById('home-services');
// Enough cards for a full grid on desktop; the complete list has its own page.
const PREVIEW_COUNT = 6;

function renderPreview() {
  if (!grid) return;
  loadServices((services, { changed }) => { if (changed) paintPreview(services); });
}

function paintPreview(services) {
  if (!services.length) {
    grid.innerHTML = '<p class="text-sub">Service information is unavailable right now. Please call the clinic.</p>';
    return;
  }

  grid.innerHTML = services.slice(0, PREVIEW_COUNT).map((service) => {
    const name = esc(service.service_name);
    const id = Number(service.id);
    // The booking form reads ?service= and starts with this treatment chosen.
    const bookHref = Number.isInteger(id) && id > 0 ? 'book?service=' + id : 'book';
    return '<article class="site-card site-service-card home-service-card">' +
      '<div class="home-service-media">' +
        '<img src="' + esc(service.image_url || service.image_path || serviceImage(service.service_name)) + '" alt="" width="640" height="360" loading="lazy" decoding="async">' +
        (service.duration_minutes ? '<span class="home-service-time">' + esc(duration(service.duration_minutes)) + '</span>' : '') +
      '</div>' +
      '<div class="site-service-body">' +
        '<h3>' + name + '</h3>' +
        '<p>' + esc(service.description || '') + '</p>' +
        '<div class="site-service-meta home-service-foot">' +
          '<span class="site-service-price">' + peso(service.price) + '</span>' +
          '<a class="home-service-book" href="' + bookHref + '" aria-label="Book an appointment for ' + name + '">Book Appointment</a>' +
        '</div>' +
      '</div>' +
      '</article>';
  }).join('');
}

renderPreview();
window.addEventListener('storage', (event) => {
  if (event.key === 'br-dental-service-catalog-updated') renderPreview();
});
