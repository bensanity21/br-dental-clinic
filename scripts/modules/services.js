// scripts/modules/services.js - service catalog, cards, admin CRUD forms.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=3';

const SERVICE_PAGE_SIZE = 8;

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   updateBookingSummary: () => void,
 *   onBookService?: (serviceId: number) => Promise<void>|void,
 * }} deps
 */
export function createServices({ el, updateBookingSummary, onBookService }) {
  let catalog = [];
  const servicePageByContainer = new WeakMap();

  function serviceIllustration(name) {
    const normalized = String(name || '').toLowerCase();
    if (normalized.includes('clean') || normalized.includes('prophy')) return 'assets/services/cleaning.svg';
    if (normalized.includes('extract') || normalized.includes('molar')) return 'assets/services/extraction.svg';
    if (normalized.includes('fill') || normalized.includes('composite')) return 'assets/services/filling.svg';
    if (normalized.includes('whiten')) return 'assets/services/whitening.svg';
    if (normalized.includes('root canal')) return 'assets/services/root-canal.svg';
    if (normalized.includes('denture')) return 'assets/services/dentures.svg';
    if (normalized.includes('crown')) return 'assets/services/crown.svg';
    if (normalized.includes('fluoride')) return 'assets/services/fluoride.svg';
    if (normalized.includes('ortho') || normalized.includes('brace')) return 'assets/services/braces.svg';
    return 'assets/services/general-care.svg';
  }

  function renderServicePagination(page, pageCount) {
    if (pageCount <= 1) return '';
    const pages = new Set([1, pageCount, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pageCount));
    const ordered = [...pages].sort((a, b) => a - b);
    let previous = 0;
    const items = ordered.map((number) => {
      const gap = number - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
      previous = number;
      return gap + '<button type="button" class="pagination-page' + (number === page ? ' is-active' : '') + '" data-service-page="' + number + '" aria-label="Page ' + number + '"' + (number === page ? ' aria-current="page"' : '') + '>' + number + '</button>';
    }).join('');
    return '<nav class="pagination service-pagination" aria-label="Service pages"><button type="button" class="pagination-page" data-service-page="' + Math.max(1, page - 1) + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>' + items + '<button type="button" class="pagination-page" data-service-page="' + Math.min(pageCount, page + 1) + '" aria-label="Next page"' + (page >= pageCount ? ' disabled' : '') + '>Next</button></nav>';
  }

  function refreshServiceDescriptionToggles() {
    document.querySelectorAll('.service-card-description-wrap').forEach((wrap) => {
      const description = wrap.querySelector('.service-card-description');
      const toggle = wrap.querySelector('.service-description-toggle');
      if (!description || !toggle) return;
      requestAnimationFrame(() => {
        const isExpanded = toggle.getAttribute('aria-expanded') === 'true';
        const isOverflowing = description.scrollHeight > description.clientHeight + 1;
        toggle.classList.toggle('hidden', !isOverflowing && !isExpanded);
      });
    });
  }

  function renderServiceCards() {
    const formatServicePrice = (price) => {
      const amount = Number(price);
      return Number.isFinite(amount)
        ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
        : '₱0';
    };
    const renderCards = (container, admin = false) => {
      if (!container) return;
      if (!catalog.length) {
        container.innerHTML = '<p class="service-cards-empty">No services are currently available.</p>';
        return;
      }
      const page = servicePageByContainer.get(container) || 1;
      const pageCount = Math.max(1, Math.ceil(catalog.length / SERVICE_PAGE_SIZE));
      const safePage = Math.min(page, pageCount);
      servicePageByContainer.set(container, safePage);
      const firstItemIndex = (safePage - 1) * SERVICE_PAGE_SIZE;
      const visibleServices = catalog.slice(firstItemIndex, safePage * SERVICE_PAGE_SIZE);
      container.innerHTML = visibleServices.map((service) => {
        const name = escapeHtml(service.service_name || 'Dental service');
        const image = service.image_url || service.image_path || serviceIllustration(service.service_name);
        const minutes = Number(service.duration_minutes);
        const durationText = Number.isFinite(minutes) && minutes > 0
          ? (minutes >= 60
              ? (minutes % 60 === 0 ? (minutes / 60) + ' hr' : Math.floor(minutes / 60) + ' hr ' + (minutes % 60) + ' min')
              : minutes + ' min')
          : '';
        const inactive = admin && Number(service.is_active) === 0;
        const actions = admin
          ? '<div class="service-card-actions"><button type="button" class="btn btn-soft" data-service-edit="' + Number(service.id) + '">Edit</button>' +
            '<button type="button" class="icon-action-button icon-action-danger" data-service-delete="' + Number(service.id) + '" aria-label="Delete ' + name + '" title="Delete service"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6"></path></svg></button></div>'
          : '<button type="button" class="btn btn-primary service-book-button" data-service-book="' + Number(service.id) + '" aria-label="Book an appointment for ' + name + '">Book an Appointment</button>';
        return '<article class="service-card' + (inactive ? ' service-card-inactive' : '') + '">' +
          '<img class="service-card-image" src="' + escapeHtml(image) + '" alt="Illustration for ' + name + '" loading="lazy">' +
          '<div class="service-card-content">' +
          (inactive ? '<span class="status-tag status-cancelled service-card-status">Inactive</span>' : '') +
          '<h2 class="service-card-title">' + name + '</h2>' +
        '<div class="service-card-description-wrap"><p class="service-card-description is-collapsed">' + escapeHtml(service.description || 'Ask the clinic for more information about this treatment.') + '</p>' +
          '<button type="button" class="service-description-toggle hidden" aria-expanded="false">Read more</button></div>' +
          '<div class="service-card-bottom"><div class="service-card-price"><span>Price</span><strong>' + formatServicePrice(service.price || 0) + '</strong>' +
          (durationText ? '<span class="service-card-duration">' + escapeHtml(durationText) + '</span>' : '') +
          '</div>' + actions + '</div>' +
          '</div>' +
          '</article>';
      }).join('') + renderServicePagination(safePage, pageCount);
    };
    renderCards(el.patientServiceCards);
    renderCards(el.adminServiceCards, true);
    refreshServiceDescriptionToggles();
  }

  async function renderServices() {
    const isAdminView = el.adminServiceCards !== null && el.adminServiceCards !== undefined;
    const endpoint = isAdminView ? 'services/manage.php' : 'services/list.php';
    const res = await api.get(endpoint);
    if (!res.success) { showToast('Failed to load services.', 'error'); return; }
    catalog = res.data || [];
    renderServiceCards();
    if (el.bookServiceSelect) {
      el.bookServiceSelect.innerHTML = '<option value="">-- Choose a Service --</option>' +
        catalog
          .filter((s) => !isAdminView || Number(s.is_active) !== 0)
          .map((s) => '<option value="' + Number(s.id) + '">' + escapeHtml(s.service_name) + '</option>').join('');
      updateBookingSummary();
    }
  }

  async function deleteService(id) {
    const confirmed = await confirmModal({
      title: 'Archive Service',
      message: 'Move this service to the archive? If it is already used by appointments it will be set to inactive instead, so past records stay intact.',
      danger: true,
    });
    if (!confirmed) return;
    const res = await api.del('services/manage.php', { id });
    if (res.success) { showToast(res.message || 'Service removed.'); await renderServices(); }
    else { showToast(res.message || 'Failed to archive service.', 'error'); }
  }

  async function openServiceForm(service = null) {
    const isEdit = Boolean(service);
    const resultPromise = openModal(isEdit ? 'Edit Service' : 'Add New Service',
      '<form id="form-service-editor">' +
      '<div class="form-group"><label for="m-service-name">Service Name</label><input id="m-service-name" type="text" maxlength="100" required></div>' +
      '<div class="form-group"><label for="m-service-description">Description</label><textarea id="m-service-description" rows="3" required></textarea></div>' +
      '<div class="form-group"><label for="m-service-price">Price (₱)</label><input id="m-service-price" type="number" min="0" step="0.01" required></div>' +
      '<div class="form-group"><label for="m-service-duration">Estimated duration (minutes)</label>' +
      '<input id="m-service-duration" type="number" min="15" max="480" step="15" value="60" required>' +
      '<span class="field-hint">Used to plan how long the appointment needs.</span></div>' +
      '<div class="form-group"><label for="m-service-active">Status</label>' +
      '<select id="m-service-active"><option value="1">Active — shown to patients</option>' +
      '<option value="0">Inactive — hidden from patients</option></select></div>' +
      '</form>', [
        { text: 'Cancel', class: 'btn-outline', value: false },
        { text: 'Confirm', class: 'btn-primary', value: () => ({
          service_name: document.getElementById('m-service-name').value.trim(),
          description: document.getElementById('m-service-description').value.trim(),
          price: document.getElementById('m-service-price').value,
          duration_minutes: document.getElementById('m-service-duration').value,
          is_active: Number(document.getElementById('m-service-active').value),
        }) },
      ]);
    document.getElementById('m-service-name').value = service?.service_name || '';
    document.getElementById('m-service-description').value = service?.description || '';
    document.getElementById('m-service-price').value = service?.price ?? '';
    document.getElementById('m-service-duration').value = service?.duration_minutes ?? 60;
    document.getElementById('m-service-active').value = String(service && Number(service.is_active) === 0 ? 0 : 1);
    const values = await resultPromise;
    if (!values) return;
    if (!values.service_name || !values.description || values.price === '' || !Number.isFinite(Number(values.price)) || Number(values.price) < 0) {
      showToast('Enter a service name, description, and valid non-negative price.', 'error');
      return;
    }
    const duration = Number(values.duration_minutes);
    if (!Number.isFinite(duration) || duration < 15 || duration > 480) {
      showToast('Duration must be between 15 and 480 minutes.', 'error');
      return;
    }
    const payload = {
      ...values,
      price: Number(values.price),
      duration_minutes: duration,
      is_active: Number(values.is_active) === 0 ? 0 : 1,
    };
    const response = isEdit
      ? await api.patch('services/manage.php', { id: Number(service.id), ...payload })
      : await api.post('services/manage.php', payload);
    if (!response.success) {
      showToast(response.message || (isEdit ? 'Could not update service.' : 'Could not add service.'), 'error');
      return;
    }
    showToast(isEdit ? 'Service updated successfully.' : 'Service added successfully.');
    if (el.adminServiceCards) servicePageByContainer.set(el.adminServiceCards, 1);
    await renderServices();
  }

  function bindServiceCards() {
    if (el.adminServiceCards) {
      el.adminServiceCards.addEventListener('click', async (event) => {
        const pageButton = event.target.closest('[data-service-page]');
        if (pageButton) {
          servicePageByContainer.set(el.adminServiceCards, Number(pageButton.dataset.servicePage));
          renderServiceCards();
          return;
        }
        const editButton = event.target.closest('[data-service-edit]');
        const deleteButton = event.target.closest('[data-service-delete]');
        if (editButton) {
          const service = catalog.find((item) => Number(item.id) === Number(editButton.dataset.serviceEdit));
          if (service) await openServiceForm(service);
        } else if (deleteButton) {
          await deleteService(Number(deleteButton.dataset.serviceDelete));
        }
      });
    }
    if (el.patientServiceCards) {
      el.patientServiceCards.addEventListener('click', async (event) => {
        const pageButton = event.target.closest('[data-service-page]');
        if (pageButton) {
          servicePageByContainer.set(el.patientServiceCards, Number(pageButton.dataset.servicePage));
          renderServiceCards();
          return;
        }
        const bookButton = event.target.closest('[data-service-book]');
        if (!bookButton) return;
        const serviceId = Number(bookButton.dataset.serviceBook);
        if (!Number.isInteger(serviceId) || serviceId <= 0) return;
        if (onBookService) await onBookService(serviceId);
      });
    }
    const addServiceButton = document.getElementById('btn-modal-service');
    if (addServiceButton) addServiceButton.addEventListener('click', () => openServiceForm());

    window.addEventListener('resize', refreshServiceDescriptionToggles, { passive: true });
    document.addEventListener('click', (event) => {
      const toggle = event.target.closest('.service-description-toggle');
      if (!toggle) return;
      const description = toggle.previousElementSibling;
      if (!description) return;
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      description.classList.toggle('is-collapsed', !expanded);
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? 'Show less' : 'Read more';
    });
  }

  // Legacy global used by older call sites / tests.
  window.deleteService = (id) => deleteService(id);

  return {
    getCatalog: () => catalog,
    renderServices,
    renderAdminServices: renderServices,
    renderServiceCards,
    openServiceForm,
    deleteService,
    bindServiceCards,
  };
}
