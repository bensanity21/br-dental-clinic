// scripts/booking-steps.js - Step-by-step layer over an existing booking form.
//
// The form keeps its own fields, availability lookup, validation and submit
// handler. This file only changes how it is presented:
//   - one step at a time with a progress indicator and Back / Next
//   - service and dentist cards, a calendar and time-slot chips that set the
//     original <select>/<input> values and fire the same change events
//   - a review step, friendly inline errors, close (button or Escape) with a
//     warning before entered information is discarded, and a success screen.
//
// Markup contract (see book.html and user.html):
//   form[data-booking-steps] > .bk-progress, .bk-step[data-step] ..., .bk-nav
//   [data-bk-choices="<select id>"]   card grid for a select
//   [data-bk-calendar]                calendar for the date input
//   [data-bk-times]                   chip list for the time select
//   [data-bk-review]                  review list (last step)

import { api } from './api.js?v=17';
import { createBookingCalendar, formatLongDate } from './booking-calendar.js?v=4';

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function peso(price) {
  const amount = Number(price);
  if (!Number.isFinite(amount)) return '';
  return '₱' + amount.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function durationText(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? h + ' hr ' + rest + ' min' : h + ' hr';
}

/** [1,2,3,4,5,6] -> "Mon–Sat"; [1,3,5] -> "Mon, Wed, Fri" */
function weekdaysText(days) {
  const list = [...new Set((days || []).map(Number))].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!list.length) return '';
  const contiguous = list.every((d, i) => i === 0 || d === list[i - 1] + 1);
  if (contiguous && list.length >= 3) return WEEKDAY_SHORT[list[0] - 1] + '–' + WEEKDAY_SHORT[list[list.length - 1] - 1];
  return list.map((d) => WEEKDAY_SHORT[d - 1]).join(', ');
}

function timeMinutes(label) {
  const match = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(String(label).trim());
  if (!match) return null;
  let hours = Number(match[1]) % 12;
  if (match[3].toUpperCase() === 'PM') hours += 12;
  return hours * 60 + Number(match[2]);
}

/** A small accessible confirm dialog for pages without the portal modal. */
function nativeConfirm({ title, message, confirmLabel = 'Discard', cancelLabel = 'Keep editing' }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'bk-dialog';
    dialog.setAttribute('aria-labelledby', 'bk-dialog-title');
    dialog.innerHTML = '<h2 id="bk-dialog-title">' + escapeHtml(title) + '</h2><p>' + escapeHtml(message) + '</p>' +
      '<div class="bk-dialog-actions"><button type="button" class="btn btn-outline" data-cancel>' + escapeHtml(cancelLabel) + '</button>' +
      '<button type="button" class="btn btn-danger" data-confirm>' + escapeHtml(confirmLabel) + '</button></div>';
    document.body.appendChild(dialog);
    const finish = (value) => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    dialog.querySelector('[data-confirm]').addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
    dialog.showModal();
    dialog.querySelector('[data-cancel]').focus();
  });
}

/**
 * @param {object} config
 * @param {HTMLFormElement} config.form
 * @param {string} config.serviceId  id of the service <select>
 * @param {string} config.dentistId  id of the dentist <select>
 * @param {string} config.dateId     id of the date <input>
 * @param {string} config.timeId     id of the time <select>
 * @param {string} [config.paymentId]
 * @param {string} [config.notesId]
 * @param {HTMLElement} [config.summary]   element whose [data-bk-sum] fields are filled
 * @param {() => void} config.onClose      what closing does (after any warning)
 * @param {(opts: object) => Promise<boolean>} [config.confirm]
 * @param {{date?: string, dentist?: string, service?: string}} [config.prefill]
 */
export function createBookingSteps(config) {
  const { form } = config;
  if (!form) return null;
  const root = form.closest('[data-bk-root]') || form;
  const steps = [...form.querySelectorAll('.bk-step')];
  const progress = [...form.querySelectorAll('.bk-progress [data-bk-goto]')];
  const backButton = form.querySelector('[data-bk-back]');
  const nextButton = form.querySelector('[data-bk-next]');
  const submitButton = form.querySelector('[type="submit"]');
  const success = root.querySelector('[data-bk-success]');
  const $ = (id) => (id ? document.getElementById(id) : null);
  const serviceSelect = $(config.serviceId);
  const dentistSelect = $(config.dentistId);
  const dateInput = $(config.dateId);
  const timeSelect = $(config.timeId);
  const paymentSelect = $(config.paymentId);
  const notesInput = $(config.notesId);
  const confirm = config.confirm || nativeConfirm;

  let current = 0;
  let furthest = 0;
  let services = [];
  let dentists = [];
  let snapshot = null;
  let calendar = null;
  let prefillPending = config.prefill && (config.prefill.date || config.prefill.dentist || config.prefill.service)
    ? { ...config.prefill } : null;

  const fire = (el) => el && el.dispatchEvent(new Event('change', { bubbles: true }));
  const optionText = (select) => (select && select.value ? select.selectedOptions[0]?.text || '' : '');
  const serviceMeta = () => services.find((s) => String(s.id) === String(serviceSelect?.value)) || null;
  const dentistMeta = () => dentists.find((d) => String(d.id) === String(dentistSelect?.value)) || null;

  root.classList.add('bk-enhanced');

  // ---------------------------------------------------------------- errors
  function errorSlot(field) {
    const group = field.closest('.form-group') || field.parentElement;
    let slot = field.id ? document.getElementById(field.id + '-error') : null;
    if (!slot || !group.contains(slot)) slot = group.querySelector('.bk-error');
    if (!slot) {
      slot = document.createElement('span');
      slot.className = 'field-error bk-error';
      slot.id = (field.id || 'bk-field') + '-bk-error';
      slot.setAttribute('role', 'alert');
      group.appendChild(slot);
    }
    return slot;
  }
  function setError(field, message) {
    const slot = errorSlot(field);
    slot.textContent = message || '';
    const group = field.closest('.form-group');
    group?.classList.toggle('has-error', Boolean(message));
    field.setAttribute('aria-invalid', message ? 'true' : 'false');
    const proxy = group?.querySelector('[data-bk-proxy]');
    if (proxy) {
      proxy.setAttribute('aria-invalid', message ? 'true' : 'false');
      if (message) proxy.setAttribute('aria-describedby', slot.id);
    }
  }

  function messageFor(field) {
    if (field.dataset.bkError) return field.dataset.bkError;
    if (field === serviceSelect) return 'Choose a service to continue.';
    if (field === dentistSelect) return 'Choose a dentist to continue.';
    if (field === dateInput) return 'Choose an available date on the calendar.';
    if (field === timeSelect) return 'Choose one of the available times.';
    if (field.type === 'checkbox') return 'Please tick this box to continue.';
    return field.validationMessage || 'Please complete this field.';
  }

  function validateStep(index, { focus = true } = {}) {
    const step = steps[index];
    if (!step) return true;
    let firstInvalid = null;
    step.querySelectorAll('input, select, textarea').forEach((field) => {
      if (field.closest('.hidden')) return;
      const always = field.hasAttribute('data-bk-always');
      if (!always && (field.disabled || !field.required)) return;
      const empty = field.type === 'checkbox' ? !field.checked : !String(field.value || '').trim();
      const invalid = empty || (!field.disabled && !field.checkValidity());
      setError(field, invalid ? messageFor(field) : '');
      if (invalid && !firstInvalid) firstInvalid = field;
    });
    if (firstInvalid && focus) {
      const proxy = firstInvalid.closest('.form-group')?.querySelector('[data-bk-proxy] button:not([disabled]), [data-bk-proxy] [tabindex="0"]');
      (proxy || firstInvalid).focus({ preventScroll: true });
      // Bring the whole field (label and message included) into view.
      firstInvalid.closest('.form-group')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    return !firstInvalid;
  }

  // ------------------------------------------------------------- navigation
  function showStep(index, { focus = true } = {}) {
    current = Math.max(0, Math.min(index, steps.length - 1));
    furthest = Math.max(furthest, current);
    steps.forEach((step, i) => {
      step.hidden = i !== current;
      step.classList.toggle('is-active', i === current);
    });
    progress.forEach((button, i) => {
      const item = button.closest('li');
      item?.classList.toggle('is-current', i === current);
      item?.classList.toggle('is-done', i < current);
      button.disabled = i > furthest;
      if (i === current) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
    });
    const isLast = current === steps.length - 1;
    if (backButton) backButton.hidden = current === 0;
    if (nextButton) nextButton.hidden = isLast;
    if (submitButton) submitButton.hidden = !isLast;
    if (isLast) renderReview();
    config.onStepChange?.(current);
    if (focus) {
      const heading = steps[current].querySelector('.bk-step-title');
      heading?.setAttribute('tabindex', '-1');
      heading?.focus({ preventScroll: true });
      const top = root.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.5) root.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
  }

  nextButton?.addEventListener('click', () => {
    if (!validateStep(current)) return;
    showStep(current + 1);
  });
  backButton?.addEventListener('click', () => showStep(current - 1));
  progress.forEach((button, i) => button.addEventListener('click', () => {
    if (i > current) {
      for (let s = current; s < i; s++) { if (!validateStep(s)) { showStep(s); return; } }
    }
    showStep(i);
  }));
  // Enter in a text field moves forward instead of submitting early.
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target.tagName === 'TEXTAREA' || event.target.tagName === 'BUTTON') return;
    if (current < steps.length - 1) { event.preventDefault(); nextButton?.click(); }
  });
  // The real submit only runs from the review step; earlier Enter presses are caught above.
  form.addEventListener('submit', (event) => {
    if (current !== steps.length - 1) {
      event.preventDefault();
      event.stopImmediatePropagation();
      nextButton?.click();
      return;
    }
    for (let s = 0; s < steps.length - 1; s++) {
      if (!validateStep(s, { focus: false })) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showStep(s);
        validateStep(s);
        return;
      }
    }
    snapshot = reviewRows();
  }, true);

  // ------------------------------------------------------- choice cards
  function renderChoices(select) {
    if (!select) return;
    const host = form.querySelector('[data-bk-choices="' + select.id + '"]');
    if (!host) return;
    const options = [...select.options].filter((o) => o.value);
    if (!options.length) {
      const text = select.options[0]?.text || 'Loading…';
      host.innerHTML = '<p class="bk-empty' + (/loading/i.test(text) ? ' is-loading' : '') + '">' + escapeHtml(/loading/i.test(text) ? text : 'Nothing to choose from right now. Please call the clinic.') + '</p>';
      return;
    }
    const isService = select === serviceSelect;
    host.innerHTML = options.map((option) => {
      const selected = option.value === select.value;
      let meta = '';
      if (isService) {
        const s = services.find((x) => String(x.id) === option.value);
        const bits = [s ? peso(s.price) : '', s ? durationText(s.duration_minutes) : ''].filter(Boolean);
        meta = (s?.description ? '<span class="bk-choice-desc">' + escapeHtml(s.description) + '</span>' : '') +
          (bits.length ? '<span class="bk-choice-meta">' + bits.map(escapeHtml).join(' · ') + '</span>' : '');
      } else {
        const d = dentists.find((x) => String(x.id) === option.value);
        const days = d ? weekdaysText(d.working_weekdays) : '';
        meta = '<span class="bk-choice-desc">' + escapeHtml(d?.specialization || 'General Dentistry') + '</span>' +
          (days ? '<span class="bk-choice-meta">Works ' + escapeHtml(days) + '</span>' : '');
      }
      const initials = !isService
        ? '<span class="bk-choice-avatar" aria-hidden="true">' + escapeHtml(option.text.replace(/^Dr\.?\s+/i, '').split(/\s+/).slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('')) + '</span>'
        : '';
      return '<button type="button" role="radio" class="bk-choice' + (selected ? ' is-selected' : '') + '" data-value="' + escapeHtml(option.value) + '"' +
        ' aria-checked="' + selected + '" tabindex="' + (selected || (!select.value && option === options[0]) ? '0' : '-1') + '">' +
        initials + '<span class="bk-choice-body"><span class="bk-choice-name">' + escapeHtml(option.text) + '</span>' + meta + '</span>' +
        '<span class="bk-choice-check" aria-hidden="true"></span></button>';
    }).join('');
  }

  function bindChoices(select) {
    if (!select) return;
    const host = form.querySelector('[data-bk-choices="' + select.id + '"]');
    if (!host) return;
    host.setAttribute('role', 'radiogroup');
    host.setAttribute('data-bk-proxy', '');
    const label = select.closest('.form-group')?.querySelector('label');
    if (label) {
      label.id = label.id || select.id + '-label';
      host.setAttribute('aria-labelledby', label.id);
      label.removeAttribute('for');
    }
    select.classList.add('bk-native');
    select.setAttribute('aria-hidden', 'true');
    select.tabIndex = -1;
    host.addEventListener('click', (event) => {
      const card = event.target.closest('[data-value]');
      if (!card) return;
      if (select.value !== card.dataset.value) {
        select.value = card.dataset.value;
        fire(select);
      }
      setError(select, '');
      renderChoices(select);
      host.querySelector('[data-value="' + CSS.escape(card.dataset.value) + '"]')?.focus();
    });
    host.addEventListener('keydown', (event) => {
      const cards = [...host.querySelectorAll('[data-value]')];
      const index = cards.indexOf(event.target.closest('[data-value]'));
      if (index < 0) return;
      const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!delta) return;
      event.preventDefault();
      const target = cards[(index + delta + cards.length) % cards.length];
      target.click();
    });
    select.addEventListener('change', () => renderChoices(select));
    new MutationObserver(() => { renderChoices(select); applyPrefill(); }).observe(select, { childList: true });
    renderChoices(select);
  }

  // ------------------------------------------------------------ time chips
  function renderTimes() {
    const host = form.querySelector('[data-bk-times]');
    if (!host || !timeSelect) return;
    const options = [...timeSelect.options].filter((o) => o.value);
    if (timeSelect.disabled || !options.length) {
      const text = timeSelect.options[0]?.text || '';
      const message = !dateInput?.value
        ? 'Pick a date on the calendar to see available times.'
        : (/checking/i.test(text) ? 'Checking available times…' : (/could not/i.test(text) ? text : 'No free times on this date. Please choose another date.'));
      host.innerHTML = '<p class="bk-empty' + (/checking/i.test(message) ? ' is-loading' : '') + '">' + escapeHtml(message) + '</p>';
      return;
    }
    const groups = { Morning: [], Afternoon: [], Evening: [] };
    options.forEach((option) => {
      const minutes = timeMinutes(option.value);
      const key = minutes === null || minutes < 720 ? 'Morning' : (minutes < 1020 ? 'Afternoon' : 'Evening');
      groups[key].push(option);
    });
    let first = true;
    host.innerHTML = Object.entries(groups).filter(([, list]) => list.length).map(([name, list]) =>
      '<div class="bk-time-group"><p class="bk-time-label">' + name + '</p><div class="bk-time-chips">' +
      list.map((option) => {
        const selected = option.value === timeSelect.value;
        const tab = selected || (!timeSelect.value && first) ? '0' : '-1';
        first = false;
        return '<button type="button" role="radio" class="bk-chip' + (selected ? ' is-selected' : '') + '" data-value="' + escapeHtml(option.value) + '" aria-checked="' + selected + '" tabindex="' + tab + '">' + escapeHtml(option.text) + '</button>';
      }).join('') + '</div></div>').join('');
  }

  function bindTimes() {
    const host = form.querySelector('[data-bk-times]');
    if (!host || !timeSelect) return;
    host.setAttribute('role', 'radiogroup');
    host.setAttribute('data-bk-proxy', '');
    const label = timeSelect.closest('.form-group')?.querySelector('label');
    if (label) {
      label.id = label.id || timeSelect.id + '-label';
      host.setAttribute('aria-labelledby', label.id);
      label.removeAttribute('for');
    }
    host.setAttribute('aria-live', 'polite');
    timeSelect.classList.add('bk-native');
    timeSelect.setAttribute('aria-hidden', 'true');
    timeSelect.tabIndex = -1;
    timeSelect.setAttribute('data-bk-always', '');
    host.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-value]');
      if (!chip) return;
      timeSelect.value = chip.dataset.value;
      fire(timeSelect);
      setError(timeSelect, '');
      renderTimes();
      host.querySelector('[data-value="' + CSS.escape(chip.dataset.value) + '"]')?.focus();
    });
    host.addEventListener('keydown', (event) => {
      const chips = [...host.querySelectorAll('[data-value]')];
      const index = chips.indexOf(event.target.closest('[data-value]'));
      const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (index < 0 || !delta) return;
      event.preventDefault();
      chips[(index + delta + chips.length) % chips.length].click();
    });
    timeSelect.addEventListener('change', renderTimes);
    new MutationObserver(renderTimes).observe(timeSelect, { childList: true, attributes: true, attributeFilter: ['disabled'] });
    renderTimes();
  }

  // -------------------------------------------------------------- calendar
  function bindCalendar() {
    const host = form.querySelector('[data-bk-calendar]');
    if (!host || !dateInput) return;
    dateInput.classList.add('bk-native');
    dateInput.setAttribute('aria-hidden', 'true');
    dateInput.tabIndex = -1;
    dateInput.setAttribute('data-bk-always', '');
    host.setAttribute('data-bk-proxy', '');
    const label = dateInput.closest('.form-group')?.querySelector('label');
    if (label) { label.id = label.id || dateInput.id + '-label'; label.removeAttribute('for'); }
    const chosen = form.querySelector('[data-bk-date-text]');
    const showChosen = () => { if (chosen) chosen.textContent = dateInput.value ? formatLongDate(dateInput.value) : 'No date chosen yet'; };
    calendar = createBookingCalendar(host, {
      value: dateInput.value,
      label: label ? label.textContent.replace('*', '').trim() : 'Appointment date',
      getParams: () => ({ dentist_id: dentistSelect?.value || '', service_id: serviceSelect?.value || '' }),
      onSelect: (date) => {
        if (dateInput.value !== date) { dateInput.value = date; fire(dateInput); }
        setError(dateInput, '');
        showChosen();
      },
      onLoad: ({ failed, availability }) => {
        // A date that the new dentist/service cannot take is cleared, so the
        // existing slot lookup never runs for an impossible date.
        const value = dateInput.value;
        if (!failed && value && availability[value] && !availability[value].available) {
          dateInput.value = '';
          fire(dateInput);
          calendar.setValue('');
          showChosen();
        }
      },
    });
    [serviceSelect, dentistSelect].forEach((select) => select?.addEventListener('change', () => calendar.refresh()));
    dateInput.addEventListener('change', () => { if (calendar.getValue() !== dateInput.value) calendar.setValue(dateInput.value); showChosen(); });
    showChosen();
  }

  // --------------------------------------------------------------- review
  function reviewRows() {
    const s = serviceMeta();
    const rows = [
      { label: 'Service', value: optionText(serviceSelect), step: 0 },
      { label: 'Estimated price', value: s ? peso(s.price) : '', step: 0, noEdit: true },
      { label: 'Estimated duration', value: s ? durationText(s.duration_minutes) : '', step: 0, noEdit: true },
      { label: 'Dentist', value: optionText(dentistSelect), step: 0 },
      { label: 'Date', value: dateInput?.value ? formatLongDate(dateInput.value) : '', step: 1 },
      { label: 'Time', value: timeSelect?.value || '', step: 1 },
    ];
    if (paymentSelect) rows.push({ label: 'Payment preference', value: optionText(paymentSelect), step: 2 });
    if (notesInput) rows.push({ label: 'Notes', value: notesInput.value.trim() || 'None', step: 2 });
    return rows.filter((row) => row.value);
  }

  function renderReview() {
    const host = form.querySelector('[data-bk-review]');
    if (!host) return;
    host.innerHTML = reviewRows().map((row) =>
      '<div class="bk-review-row"><dt>' + escapeHtml(row.label) + '</dt><dd>' + escapeHtml(row.value) +
      '</dd><dd class="bk-review-edit">' + (row.noEdit ? '' : '<button type="button" class="bk-link" data-bk-edit="' + row.step + '" aria-label="Edit ' + escapeHtml(row.label.toLowerCase()) + '">Edit</button>') + '</dd></div>').join('');
  }
  form.querySelector('[data-bk-review]')?.addEventListener('click', (event) => {
    const edit = event.target.closest('[data-bk-edit]');
    if (edit) showStep(Number(edit.dataset.bkEdit));
  });

  // --------------------------------------------------------------- summary
  function renderSummary() {
    const summary = config.summary;
    if (!summary) return;
    const s = serviceMeta();
    const values = {
      service: optionText(serviceSelect),
      price: s ? peso(s.price) : '',
      duration: s ? durationText(s.duration_minutes) : '',
      dentist: optionText(dentistSelect),
      date: dateInput?.value ? formatLongDate(dateInput.value) : '',
      time: timeSelect?.value || '',
      payment: optionText(paymentSelect),
    };
    summary.querySelectorAll('[data-bk-sum]').forEach((node) => {
      const value = values[node.dataset.bkSum];
      node.textContent = value || 'Not chosen yet';
      node.classList.toggle('is-empty', !value);
    });
  }
  ['change', 'input'].forEach((type) => form.addEventListener(type, renderSummary));
  // Clear a field's error as soon as it has been fixed.
  form.addEventListener('change', (event) => {
    const field = event.target;
    if (!field.closest?.('.form-group.has-error')) return;
    const filled = field.type === 'checkbox' ? field.checked : Boolean(String(field.value || '').trim());
    if (filled && (field.disabled || field.checkValidity())) setError(field, '');
  });

  // Summary is open beside the steps on desktop and collapsible on mobile.
  const summaryDetails = root.querySelector('details.bk-summary-details');
  if (summaryDetails) {
    const wide = matchMedia('(min-width: 900px)');
    const sync = () => { summaryDetails.open = wide.matches; };
    sync();
    wide.addEventListener?.('change', sync);
    summaryDetails.querySelector('summary')?.addEventListener('click', (event) => { if (wide.matches) event.preventDefault(); });
  }

  // ----------------------------------------------------------- close/discard
  function isDirty() {
    if ([serviceSelect, dentistSelect, dateInput, timeSelect].some((f) => f && f.value)) return true;
    if (notesInput && notesInput.value.trim()) return true;
    if (paymentSelect && paymentSelect.selectedIndex > 0) return true;
    return [...form.querySelectorAll('input[type="checkbox"]')].some((c) => c.checked);
  }

  async function requestClose() {
    if (root.classList.contains('is-success') || !isDirty()) { config.onClose?.(); return; }
    const ok = await confirm({
      title: 'Discard booking',
      message: 'Discard booking',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      danger: true,
    });
    if (!ok) return;
    resetFlow();
    if (typeof config.onDiscard === 'function') config.onDiscard();
    else config.onClose?.();
  }

  function resetFlow() {
    form.reset();
    [serviceSelect, dentistSelect, dateInput, timeSelect, paymentSelect].forEach((field) => fire(field));
    form.querySelectorAll('.has-error').forEach((g) => g.classList.remove('has-error'));
    form.querySelectorAll('.bk-error, .field-error').forEach((e) => { e.textContent = ''; });
    calendar?.setValue('');
    furthest = 0;
    showStep(0, { focus: false });
    renderSummary();
  }

  root.querySelectorAll('[data-bk-close]').forEach((button) => button.addEventListener('click', requestClose));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!root.isConnected || root.closest('[hidden], .hidden') || root.offsetParent === null) return;
    // Leave Escape to open dialogs, menus and the mobile nav.
    if (document.querySelector('dialog[open], .modal-backdrop:not(.hidden), .site-nav-links.is-open, [aria-expanded="true"]')) return;
    event.preventDefault();
    requestClose();
  });

  // --------------------------------------------------------------- success
  function showSuccess({ title, message, actions = [], rows = snapshot || reviewRows(), content = null } = {}) {
    if (!success) return;
    root.classList.add('is-success');
    form.hidden = true;
    root.querySelector('.bk-summary-wrap')?.setAttribute('hidden', '');
    const list = rows.length ? '<dl class="bk-review bk-success-list">' + rows.filter((r) => r.label !== 'Notes').map((r) => '<div class="bk-review-row"><dt>' + escapeHtml(r.label) + '</dt><dd>' + escapeHtml(r.value) + '</dd></div>').join('') + '</dl>' : '';
    success.innerHTML = '<div class="bk-success-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg></div>' +
      '<h2 class="bk-success-title" tabindex="-1">' + escapeHtml(title || 'Request sent') + '</h2>' +
      (message ? '<p class="bk-success-message">' + escapeHtml(message) + '</p>' : '') + list +
      '<div class="bk-success-actions"></div>';
    const actionsHost = success.querySelector('.bk-success-actions');
    if (content) success.insertBefore(content, actionsHost);
    actions.forEach((action) => {
      const button = document.createElement(action.href ? 'a' : 'button');
      if (action.href) button.href = action.href; else button.type = 'button';
      button.className = 'btn ' + (action.primary ? 'btn-primary btn-book' : 'btn-outline');
      button.textContent = action.label;
      if (action.onClick) button.addEventListener('click', action.onClick);
      actionsHost.appendChild(button);
    });
    success.hidden = false;
    success.querySelector('.bk-success-title')?.focus();
    root.scrollIntoView({ block: 'start' });
  }

  function hideSuccess() {
    if (!success) return;
    root.classList.remove('is-success');
    success.hidden = true;
    form.hidden = false;
    root.querySelector('.bk-summary-wrap')?.removeAttribute('hidden');
  }

  function startOver() {
    hideSuccess();
    resetFlow();
    snapshot = null;
    steps[0]?.querySelector('.bk-step-title')?.focus();
  }

  // --------------------------------------------------------------- prefill
  function applyPrefill() {
    if (!prefillPending) return;
    const p = prefillPending;
    if (p.service && serviceSelect && [...serviceSelect.options].some((o) => o.value === String(p.service))) {
      if (serviceSelect.value !== String(p.service)) { serviceSelect.value = String(p.service); fire(serviceSelect); }
      delete p.service;
    }
    if (p.dentist && dentistSelect && [...dentistSelect.options].some((o) => o.value === String(p.dentist))) {
      if (dentistSelect.value !== String(p.dentist)) { dentistSelect.value = String(p.dentist); fire(dentistSelect); }
      delete p.dentist;
    }
    if (p.date && dateInput && /^\d{4}-\d{2}-\d{2}$/.test(p.date) && !p.dentist) {
      if (dateInput.value !== p.date) { dateInput.value = p.date; fire(dateInput); }
      delete p.date;
    }
    if (!p.service && !p.dentist && !p.date) prefillPending = null;
  }

  // ------------------------------------------------------------------ init
  async function loadMeta() {
    const [svc, den] = await Promise.all([api.get('services/list.php'), api.get('dentists/list.php')]);
    services = svc.success && Array.isArray(svc.data) ? svc.data : [];
    dentists = den.success && Array.isArray(den.data) ? den.data : [];
    renderChoices(serviceSelect);
    renderChoices(dentistSelect);
    renderSummary();
  }

  bindChoices(serviceSelect);
  bindChoices(dentistSelect);
  bindCalendar();
  bindTimes();
  showStep(0, { focus: false });
  loadMeta();
  applyPrefill();
  renderSummary();

  return {
    showStep,
    showSuccess,
    hideSuccess,
    startOver,
    refresh() { renderChoices(serviceSelect); renderChoices(dentistSelect); renderTimes(); renderSummary(); calendar?.refresh(); },
    get snapshot() { return snapshot; },
    get currentStep() { return current; },
  };
}
