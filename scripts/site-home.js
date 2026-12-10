// scripts/site-home.js - Landing page: live clinic details, the Clinic Hours
// card and a service preview.
import {
  esc, peso, duration, loadClinicInfo, loadServices, serviceImage,
  initSiteNav, initBookingLinks, stampYear,
} from './site.js?v=14';
import { renderAllClinicHours } from './clinic-hours.js?v=1';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo().then(renderAllClinicHours);

const grid = document.getElementById('home-services');
// Enough cards for a full grid on desktop; the complete list has its own page.
const PREVIEW_COUNT = 6;

async function renderPreview() {
  if (!grid) return;
  const services = await loadServices();
  if (!services.length) {
    grid.innerHTML = '<p class="text-sub">Service information is unavailable right now. Please call the clinic.</p>';
    return;
  }

  grid.innerHTML = services.slice(0, PREVIEW_COUNT).map((service) => {
    const name = esc(service.service_name);
    return '<article class="site-card site-service-card home-service-card">' +
      '<img src="' + esc(service.image_url || service.image_path || serviceImage(service.service_name)) + '" alt="" loading="lazy">' +
      '<div class="site-service-body">' +
        '<h3>' + name + '</h3>' +
        '<p>' + esc(service.description || '') + '</p>' +
        '<div class="site-service-meta">' +
          '<span class="site-service-price">' + peso(service.price) + '</span>' +
          (service.duration_minutes ? '<span class="site-service-duration">' + esc(duration(service.duration_minutes)) + '</span>' : '') +
        '</div>' +
      '</div>' +
      '</article>';
  }).join('');
}

renderPreview();
window.addEventListener('storage', (event) => {
  if (event.key === 'br-dental-service-catalog-updated') renderPreview();
});
