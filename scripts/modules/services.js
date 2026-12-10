// scripts/modules/services.js - service catalog, cards, admin CRUD forms.
// UX: search + page-size + top/bottom pagination, compact cards, scroll-to-top.
import { api, showToast, confirmModal, openModal, escapeHtml } from '../portal-context.js?v=6';
import { statusBadge } from '../status-badge.js?v=1';

const DEFAULT_PAGE_SIZE = 8;
const PAGE_SIZE_OPTIONS = [8, 12, 'all'];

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
    return { page: 1, pageSize: DEFAULT_PAGE_SIZE, query: '' };
  }

  function getState(container) {
    if (!stateByContainer.has(container)) stateByContainer.set(container, defaultState());
    return stateByContainer.get(container);
  }

  function serviceIllustration(name) {
    const normalized = String(name || '').toLowerCase();
    // Order matters: partial/complete before generic "denture"; impacted molar before "extract".
    if (normalized.includes('partial') && normalized.includes('denture')) return 'assets/services/partial-dentures.jpg';
    if (normalized.includes('complete') && normalized.includes('denture')) return 'assets/services/complete-dentures.jpg';
    if (normalized.includes('denture')) return 'assets/services/complete-dentures.jpg';
    if (normalized.includes('impacted') || normalized.includes('molar')) return 'assets/services/removal-of-impacted-molar.webp';
    if (normalized.includes('extract')) return 'assets/services/tooth-extraction.jpg';
    if (normalized.includes('clean') || normalized.includes('prophy')) return 'assets/services/dental-cleaning.jpg';
    if (normalized.includes('fill') || normalized.includes('composite')) return 'assets/services/composite-filling.jpg';
    if (normalized.includes('crown')) return 'assets/services/dental-crowns.jpg';
    if (normalized.includes('fluoride')) return 'assets/services/fluoride-application.jpg';
    if (normalized.includes('ortho') || normalized.includes('brace')) return 'assets/services/orthodontic-treatment.jpg';
    if (normalized.includes('whiten')) return 'assets/services/whitening.svg';
    if (normalized.includes('root canal')) return 'assets/services/root-canal.svg';
    return 'assets/services/general-care.svg';
  }

  function filterCatalog(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return catalog.slice();
    return catalog.filter((s) => {
      const name = String(s.service_name || '').toLowerCase();
      const desc = String(s.description || '').toLowerCase();
      return name.includes(q) || desc.includes(q);
    });
  }

  function formatRange(start, end, total) {
    if (total === 0) return 'Showing 0 services';
    return `Showing ${start}–${end} of ${total} service${total === 1 ? '' : 's'}`;
  }

  function paginationNavHtml(page, pageCount, scope) {
    if (pageCount <= 1) {
      // Still show a compact "1 of 1" when only one page of results exists after search.
      return `<nav class="pagination service-pagination service-pagination--${scope}" aria-label="Service pages">` +
        `<span class="pagination-count">${page} of ${pageCount}</span></nav>`;
    }
    const pages = new Set([1, pageCount, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pageCount));
    const ordered = [...pages].sort((a, b) => a - b);
    let previous = 0;
    const items = ordered.map((number) => {
      const gap = number - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
      previous = number;
      return gap + '<button type="button" class="pagination-page' + (number === page ? ' is-active' : '') +
        '" data-service-page="' + number + '" data-service-scope="' + scope + '" aria-label="Page ' + number + '"' +
        (number === page ? ' aria-current="page"' : '') + '>' + number + '</button>';
    }).join('');
    return '<nav class="pagination service-pagination service-pagination--' + scope + '" aria-label="Service pages">' +
      '<button type="button" class="pagination-page" data-service-page="' + Math.max(1, page - 1) +
        '" data-service-scope="' + scope + '" aria-label="Previous page"' + (page <= 1 ? ' disabled' : '') + '>‹</button>' +
      items +
      '<button type="button" class="pagination-page" data-service-page="' + Math.min(pageCount, page + 1) +
        '" data-service-scope="' + scope + '" aria-label="Next page"' + (page >= pageCount ? ' disabled' : '') + '>›</button>' +
      '</nav>';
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

  function syncToolbar(scope, filtered, state, pageCount) {
    const toolbar = document.getElementById(scope + '-services-toolbar');
    if (!toolbar) return;
    const start = filtered.length === 0 ? 0 : (state.page - 1) * state.pageSize + 1;
    const end = filtered.length === 0 ? 0 : Math.min(state.page * state.pageSize, filtered.length);
    const rangeEl = toolbar.querySelector('[data-services-range]');
    if (rangeEl) rangeEl.textContent = formatRange(start, end, filtered.length);

    const topPager = toolbar.querySelector('[data-services-top-pagination]');
    if (topPager) topPager.innerHTML = paginationNavHtml(state.page, pageCount, scope);

    const search = toolbar.querySelector('[data-services-search]');
    if (search && search.value !== state.query) search.value = state.query;

    const sizeSelect = toolbar.querySelector('[data-services-page-size]');
    if (sizeSelect) sizeSelect.value = String(state.pageSize);
  }

  function goToServicePage(scope, container, nextPage) {
    const state = getState(container);
    const filtered = filterCatalog(state.query);
    const pageSize = state.pageSize;
    const pageCount = pageSize === Infinity
      ? 1
      : Math.max(1, Math.ceil(filtered.length / pageSize));
    state.page = Math.min(Math.max(1, nextPage), pageCount);
    renderServiceCards();
    scrollServicesToTop(container);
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
      const scope = admin ? 'admin' : 'patient';
      const state = getState(container);
      const filtered = filterCatalog(state.query);

      // Wire toolbar controls once per container
      const toolbar = document.getElementById(scope + '-services-toolbar');
      if (toolbar && !toolbar.dataset.wired) {
        toolbar.dataset.wired = '1';
        toolbar.querySelector('[data-services-search]')?.addEventListener('input', (event) => {
          state.query = event.target.value;
          state.page = 1;
          renderServiceCards();
        });
        toolbar.querySelector('[data-services-page-size]')?.addEventListener('change', (event) => {
          const raw = event.target.value;
          state.pageSize = raw === 'all' ? Infinity : Number(raw) || DEFAULT_PAGE_SIZE;
          state.page = 1;
          renderServiceCards();
        });
        toolbar.addEventListener('click', (event) => {
          const pageButton = event.target.closest('[data-service-page]');
          if (!pageButton || pageButton.disabled) return;
          goToServicePage(scope, container, Number(pageButton.dataset.servicePage));
        });
      }

      if (!filtered.length) {
        container.innerHTML = '<p class="service-cards-empty">' +
          (state.query ? 'No services match “' + escapeHtml(state.query) + '”.' : 'No services are currently available.') +
          '</p>';
        const bottom = document.getElementById(scope + '-services-bottom-pagination');
        if (bottom) bottom.innerHTML = '';
        syncToolbar(scope, [], state, 1);
        return;
      }

      const pageSize = state.pageSize;
      const pageCount = pageSize === Infinity
        ? 1
        : Math.max(1, Math.ceil(filtered.length / pageSize));
      state.page = Math.min(state.page, pageCount);
      const firstItemIndex = pageSize === Infinity ? 0 : (state.page - 1) * pageSize;
      const visibleServices = pageSize === Infinity
        ? filtered
        : filtered.slice(firstItemIndex, state.page * pageSize);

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

      const bottom = document.getElementById(scope + '-services-bottom-pagination');
      if (bottom) bottom.innerHTML = paginationNavHtml(state.page, pageCount, scope);
      syncToolbar(scope, filtered, state, pageCount);
    };

    renderCards(el.patientServiceCards, false);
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
    showToast((isEdit ? 'Service updated successfully.' : 'Service added successfully.') + imageFailure, imageFailure ? 'error' : 'success');
    if (el.adminServiceCards) getState(el.adminServiceCards).page = 1;
    if (el.patientServiceCards) getState(el.patientServiceCards).page = 1;
    await renderServices();
  }

  function bindServiceCards() {
    const bindPageNav = (nav, scope, container) => {
      if (!nav) return;
      nav.addEventListener('click', (event) => {
        const pageButton = event.target.closest('[data-service-page]');
        if (!pageButton || pageButton.disabled) return;
        goToServicePage(scope, container, Number(pageButton.dataset.servicePage));
      });
    };

    const bindContainer = (container, admin) => {
      if (!container) return;
      const scope = admin ? 'admin' : 'patient';
      // Bottom pager lives outside the cards grid
      bindPageNav(document.getElementById(scope + '-services-bottom-pagination'), scope, container);

      container.addEventListener('click', async (event) => {
        const pageButton = event.target.closest('[data-service-page]');
        if (pageButton) {
          goToServicePage(scope, container, Number(pageButton.dataset.servicePage));
          return;
        }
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
