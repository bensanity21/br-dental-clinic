// Shared service card markup for the patient home and Services views.
import { escapeHtml } from './escape.js';
import { serviceMediaHtml } from './service-media.js?v=4';

export function renderPatientServiceCard(service, bookingAttribute) {
  const name = escapeHtml(service.service_name || 'Dental service');
  const description = escapeHtml(service.description || 'Ask the clinic for more information about this treatment.');
  const price = Number(service.price);
  const priceText = Number.isFinite(price) && price > 0
    ? '₱' + price.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    : 'Ask the clinic';
  const minutes = Number(service.duration_minutes);
  const durationText = Number.isFinite(minutes) && minutes > 0
    ? (minutes >= 60
        ? (minutes % 60 === 0 ? (minutes / 60) + ' hr' : Math.floor(minutes / 60) + ' hr ' + (minutes % 60) + ' min')
        : minutes + ' min')
    : '';
  const duration = durationText ? '<span class="ph-service__time">' + durationText + '</span>' : '';
  return '<article class="ph-service service-card">' +
    '<div class="ph-service__media">' + serviceMediaHtml(service).replace('</div>', duration + '</div>') + '</div>' +
    '<div class="ph-service__body service-card-content">' +
      '<h3 class="service-card-title">' + name + '</h3>' +
      '<div class="service-card-description-wrap"><p class="service-card-description is-collapsed">' + description + '</p>' +
        '<button type="button" class="service-description-toggle hidden" aria-expanded="false">Read more</button></div>' +
      '<div class="ph-service__foot service-card-bottom"><span class="ph-service__price"><span>Price</span><strong>' + priceText + '</strong></span>' +
        '<button type="button" class="btn btn-primary btn-sm ph-service__book service-book-button" ' + bookingAttribute + '="' + Number(service.id) + '" aria-label="Book an appointment for ' + name + '">Book Appointment</button>' +
      '</div>' +
    '</div>' +
  '</article>';
}
