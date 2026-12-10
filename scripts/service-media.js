// scripts/service-media.js - the picture area of a service card in the patient portal.
//
// Shows the saved image or the same mapped service artwork used by the public
// site and Admin portal; a placeholder remains for assets that fail to load.
import { escapeHtml } from './escape.js';
import { serviceImage } from './service-images.js?v=1';

const PLACEHOLDER_ICON = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5.5c-1.6-1.2-3.8-1.6-5.4-.7C4.4 6 4 8.6 4.7 11c.5 1.9 1.1 3.2 1.3 5.4.2 2.4.7 4.6 2 4.6s1.5-2.4 2.2-4.3c.4-1.3.9-2 1.8-2s1.4.7 1.8 2c.7 1.9.9 4.3 2.2 4.3s1.8-2.2 2-4.6c.2-2.2.8-3.5 1.3-5.4.7-2.4.3-5-1.9-6.2-1.6-.9-3.8-.5-5.4.7z"></path></svg>';

function placeholderHtml() {
  return PLACEHOLDER_ICON + '<span>Photo coming soon</span>';
}

/** 4:3 picture frame for one service. */
export function serviceMediaHtml(service) {
  const savedUrl = typeof service?.image_url === 'string' ? service.image_url.trim() : '';
  const fallbackUrl = serviceImage(service?.service_name);
  const url = savedUrl || (typeof service?.image_path === 'string' && service.image_path.trim()) || fallbackUrl;
  return '<div class="service-media"><img class="service-media__img" src="' + escapeHtml(url) + '" data-service-fallback="' + escapeHtml(fallbackUrl) + '" alt="' +
    escapeHtml((service.service_name || 'Dental service') + ' photo') + '" loading="lazy" decoding="async" data-service-media></div>';
}

/** Swap any image that fails to load for the placeholder (bound once per container). */
export function bindServiceMediaFallback(container) {
  if (!container || container.dataset.serviceMediaBound) return;
  container.dataset.serviceMediaBound = '1';
  container.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || !img.matches('[data-service-media]')) return;
    const fallbackUrl = img.dataset.serviceFallback || '';
    if (!img.dataset.serviceFallbackAttempted && fallbackUrl && img.getAttribute('src') !== fallbackUrl) {
      img.dataset.serviceFallbackAttempted = '1';
      img.src = fallbackUrl;
      return;
    }
    const frame = img.closest('.service-media');
    if (!frame) return;
    frame.classList.add('is-placeholder');
    frame.innerHTML = placeholderHtml();
  }, true);
}
