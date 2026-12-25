// scripts/modules/services.js - service catalog, cards, admin CRUD forms.
// UX: search + page-size + top/bottom pagination, compact cards, scroll-to-top.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=9';
import { serviceMediaHtml, bindServiceMediaFallback } from '../service-media.js?v=4';
import { serviceImage } from '../service-images.js?v=2';
import { statusBadge } from '../status-badge.js?v=1';
import { createPager } from '../pagination.js?v=1';
import { renderPatientServiceCard } from '../service-card.js?v=2';
import { isPatientVisibleService } from '../service-visibility.js';

// Cards: 9 per page (a 3-column grid), with 9 / 18 / 36 to choose from.
const CARD_PAGE_SIZES = [9, 18, 36];
const SERVICE_CATALOG_STORAGE_KEY = 'br-dental-service-catalog-updated';

function notifyServiceCatalogChanged() {
  try { localStorage.setItem(SERVICE_CATALOG_STORAGE_KEY, String(Date.now())); } catch { /* storage can be disabled */ }
}

/**
 * @param {{
 *   el: Record<string, HTMLElement|null>,
 *   updateBookingSummary: () => void,
 *   onBookService?: (serviceId: number) => Promise<void>|void,
 * }} deps
 */
export function createServices({ el, updateBookingSummary, onBookService }) {
  let catalog = [];
  /** Per-container UI state: { page, pageSize, query } */
  const stateByContainer = new WeakMap();

  function defaultState() {
    return { query: '', requestId: 0 };
  }

  function getState(container) {
    if (!stateByContainer.has(container)) stateByContainer.set(container, defaultState());
    return stateByContainer.get(container);
  }

  function scrollServicesToTop(container) {
    if (!container) return;
    const view = container.closest('.page-view') || container;
    const header = view.querySelector('.page-header') || view;
    const top = header.getBoundingClientRect().top + window.scrollY - 72;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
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

  const pagers = {};
  function containerFor(scope) { return scope === 'admin' ? el.adminServiceCards : el.patientServiceCards; }
  function pagerFor(scope) {
    if (!pagers[scope]) {
      pagers[scope] = createPager({
        bottom: scope + '-services-bottom-pagination',
        top: document.querySelector('#' + scope + '-services-toolbar [data-services-top-pagination]'),
        noun: 'services', sizes: CARD_PAGE_SIZES, pageSize: CARD_PAGE_SIZES[0], label: 'Service pages',
        onChange: () => { loadServicePage(scope).then(() => scrollServicesToTop(containerFor(scope))); },
      });
    }
    return pagers[scope];
  }

  /** Load and paint one page of service cards from the server. */
  async function loadServicePage(scope) {
    const container = containerFor(scope);
    if (!container) return;
    const admin = scope === 'admin';
    const state = getState(container);
    const pager = pagerFor(scope);

    // Wire the search box once per container; a new search starts at page 1.
    const toolbar = document.getElementById(scope + '-services-toolbar');
    if (toolbar && !toolbar.dataset.wired) {
      toolbar.dataset.wired = '1';
      let searchTimer;
      toolbar.querySelector('[data-services-search]')?.addEventListener('input', (event) => {
        state.query = event.target.value;
        pager.reset();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadServicePage(scope), 180);
      });
    }

    if (!admin) {
      const query = state.query.trim().toLocaleLowerCase();
      const matching = catalog
        .filter(isPatientVisibleService)
        .filter((service) => !query || (String(service.service_name || '') + ' ' + String(service.description || '')).toLocaleLowerCase().includes(query));
      const rows = pager.slice(matching);
      if (!rows.length) {
        container.innerHTML = '<p class="service-cards-empty">' +
          (query ? 'No services match “' + escapeHtml(state.query.trim()) + '”.' : 'No services are currently available.') +
          '</p>';
        return;
      }
      bindServiceMediaFallback(container);
      container.innerHTML = rows.map((service) => renderPatientServiceCard(service, 'data-service-book')).join('');
      refreshServiceDescriptionToggles();
      return;
    }

    const params = new URLSearchParams(pager.params());
    if (state.query.trim()) params.set('q', state.query.trim());
    const requestId = ++state.requestId;
    const res = await api.get((admin ? 'services/manage.php' : 'services/list.php') + '?' + params.toString());
    if (requestId !== state.requestId) return;
    if (!res.success) {
      container.innerHTML = '<p class="service-cards-empty">' + escapeHtml(res.message || 'Services could not be loaded.') + '</p>';
      pager.update(null);
      return;
    }
    const rows = res.data || [];
    if (pager.update(res.meta?.pagination || res.pagination, rows.length)) return;
    if (!rows.length) {
      container.innerHTML = '<p class="service-cards-empty">' +
        (state.query.trim() ? 'No services match “' + escapeHtml(state.query.trim()) + '”.' : 'No services are currently available.') +
        '</p>';
      return;
    }
    const formatServicePrice = (price) => {
      const amount = Number(price);
      return Number.isFinite(amount)
        ? '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
        : '₱0';
    };

      if (!admin) bindServiceMediaFallback(container);
      if (!admin) {
        container.innerHTML = rows.map((service) => renderPatientServiceCard(service, 'data-service-book')).join('');
        refreshServiceDescriptionToggles();
        return;
      }
      container.innerHTML = rows.map((service) => {
        const name = escapeHtml(service.service_name || 'Dental service');
        // Patients see only the image saved with the service; admin keeps its preview.
        const image = service.image_url || service.image_path || serviceImage(service.service_name);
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
          : '<button type="button" class="btn btn-primary service-book-button" data-service-book="' + Number(service.id) + '" aria-label="Book an appointment for ' + name + '">Book Appointment</button>';
        return '<article class="service-card' + (inactive ? ' service-card-inactive' : '') + '">' +
          (admin
            ? '<img class="service-card-image" src="' + escapeHtml(image) + '" alt="Illustration for ' + name + '" loading="lazy">'
            : serviceMediaHtml(service)) +
          '<div class="service-card-content">' +
          (inactive ? statusBadge('Inactive', 'Inactive', 'service-card-status') : '') +
          '<h2 class="service-card-title">' + name + '</h2>' +
        '<div class="service-card-description-wrap"><p class="service-card-description is-collapsed">' + escapeHtml(service.description || 'Ask the clinic for more information about this treatment.') + '</p>' +
          '<button type="button" class="service-description-toggle hidden" aria-expanded="false">Read more</button></div>' +
          '<div class="service-card-bottom"><div class="service-card-price"><span>Price</span><strong>' + formatServicePrice(service.price || 0) + '</strong>' +
          (durationText ? '<span class="service-card-duration">' + escapeHtml(durationText) + '</span>' : '') +
          '</div>' + actions + '</div>' +
          '</div>' +
          '</article>';
      }).join('');
    refreshServiceDescriptionToggles();
  }

  function renderServiceCards() {
    return Promise.all(['patient', 'admin'].filter((scope) => containerFor(scope)).map((scope) => loadServicePage(scope)));
  }

  async function renderServices() {
    const isAdminView = el.adminServiceCards !== null && el.adminServiceCards !== undefined;
    const endpoint = isAdminView ? 'services/manage.php' : 'services/list.php';
    // The admin cards come from their own paged request, so both load together.
    const adminCards = isAdminView ? renderServiceCards() : null;
    const res = await api.get(endpoint);
    if (!res.success) { showToast('Failed to load services.', 'error'); return; }
    catalog = res.data || [];
    if (!isAdminView) catalog = catalog.filter(isPatientVisibleService);
    await (adminCards || renderServiceCards());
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
      message: 'Move this service to the archive? It will be hidden from patients while existing appointment history stays intact.',
      danger: true,
    });
    if (!confirmed) return;
    const res = await api.del('services/manage.php', { id });
    if (res.success) { notifyServiceCatalogChanged(); showToast(res.message || 'Service removed.'); await renderServices(); }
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
      '<div class="form-group"><label for="m-service-image">Service image</label><input id="m-service-image" type="file" accept="image/jpeg,image/png,image/webp"><span class="field-hint">Optional JPEG, PNG, or WebP image up to 5 MB. Selecting a file replaces the current image.</span></div>' +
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
          image_file: document.getElementById('m-service-image')?.files?.[0] || null,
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
    delete payload.image_file;
    const response = isEdit
      ? await api.patch('services/manage.php', { id: Number(service.id), ...payload })
      : await api.post('services/manage.php', payload);
    if (!response.success) {
      showToast(response.message || (isEdit ? 'Could not update service.' : 'Could not add service.'), 'error');
      return;
    }
    const imageFile = values.image_file;
    let imageFailure = '';
    if (imageFile) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(imageFile.type) || imageFile.size > 5 * 1024 * 1024) {
        imageFailure = ' The service was saved, but its image was not uploaded: choose a JPEG, PNG, or WebP image up to 5 MB.';
      } else {
        const imageForm = new FormData();
        imageForm.append('service_id', String(response.data?.id || service?.id || ''));
        imageForm.append('image', imageFile);
        const imageResponse = await api.upload('services/image.php', imageForm);
        if (!imageResponse.success) imageFailure = ' The service was saved, but its image upload failed: ' + (imageResponse.message || 'please retry from Edit Service.');
      }
    }
    notifyServiceCatalogChanged();
    showToast((isEdit ? 'Service updated successfully.' : 'Service added successfully.') + imageFailure, imageFailure ? 'error' : 'success');
    await renderServices();
  }

  function bindServiceCards() {
    const bindContainer = (container, admin) => {
      if (!container) return;
      const scope = admin ? 'admin' : 'patient';
      container.addEventListener('click', async (event) => {
        if (admin) {
          const editButton = event.target.closest('[data-service-edit]');
          const deleteButton = event.target.closest('[data-service-delete]');
          if (editButton) {
            const service = catalog.find((item) => Number(item.id) === Number(editButton.dataset.serviceEdit));
            if (service) await openServiceForm(service);
          } else if (deleteButton) {
            await deleteService(Number(deleteButton.dataset.serviceDelete));
          }
          return;
        }
        const bookButton = event.target.closest('[data-service-book]');
        if (!bookButton) return;
        const serviceId = Number(bookButton.dataset.serviceBook);
        if (!Number.isInteger(serviceId) || serviceId <= 0) return;
        if (onBookService) await onBookService(serviceId);
      });
    };
    bindContainer(el.adminServiceCards, true);
    bindContainer(el.patientServiceCards, false);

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
