// scripts/modal.js - Reusable confirmation modal (replaces browser confirm())
// Usage: confirmModal({ title, message, danger: false, onConfirm, onCancel })

const modalBackdrop = document.getElementById('modal-backdrop');
const modalTitle = document.getElementById('modal-title');
const modalBody = document.getElementById('modal-body');
const modalFooter = document.getElementById('modal-footer');

let currentResolve = null;
let previousFocus = null;
const modalDialog = modalBackdrop?.querySelector('.modal-dialog');

export function openModal(title, bodyContent, actions = []) {
  return new Promise((resolve) => {
    if (!modalBackdrop || !modalTitle || !modalBody || !modalFooter || !modalDialog) {
      resolve(false);
      return;
    }
    previousFocus = document.activeElement;
    currentResolve = resolve;
    modalTitle.textContent = title;
    if (bodyContent instanceof Node) {
      modalBody.replaceChildren(bodyContent);
    } else {
      // String bodies are the existing trusted form templates. Dynamic values
      // included in those templates must be escaped for their HTML context.
      modalBody.innerHTML = String(bodyContent ?? '');
    }
    modalFooter.replaceChildren();

    actions.forEach((act) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${act.class || 'btn-outline'}`;
      if (act.danger) btn.className += ' btn-danger';
      btn.textContent = act.text;
      if (act.value !== false) btn.dataset.modalConfirm = 'true';
      btn.addEventListener('click', async () => {
        if (typeof act.value !== 'function') {
          closeModal(act.value);
          return;
        }
        // Await async actions (e.g. an API call) so the modal is not torn down
        // before that work finishes and the dialog has exactly one backdrop.
        btn.disabled = true;
        try {
          const result = await act.value();
          // A callback can return false to keep the form open after validation
          // or an API failure. A plain Cancel action still closes immediately.
          if (result !== false) closeModal(result === undefined ? false : result);
        } catch (err) {
          console.error('Modal action failed:', err);
          closeModal(false);
        } finally {
          btn.disabled = false;
        }
      });
      modalFooter.appendChild(btn);
    });

    const requiredFields = Array.from(modalBody.querySelectorAll('input[required], select[required], textarea[required]'));
    const syncRequiredValidation = () => {
      let valid = true;
      requiredFields.forEach((field) => {
        const fieldValid = field.disabled
          ? String(field.value || '').trim() !== ''
          : field.checkValidity() && String(field.value || '').trim() !== '';
        valid = valid && fieldValid;
        field.classList.toggle('field-invalid', !fieldValid);
        field.setAttribute('aria-invalid', String(!fieldValid));
        const group = field.closest('.form-group');
        if (!group) return;
        let warning = group.querySelector('.required-field-warning');
        if (!warning) {
          warning = document.createElement('span');
          warning.className = 'required-field-warning';
          warning.id = field.id ? field.id + '-required-warning' : '';
          warning.setAttribute('role', 'alert');
          group.appendChild(warning);
        }
        warning.textContent = fieldValid ? '' : (field.validationMessage || 'This field is required.');
        if (warning.id) field.setAttribute('aria-describedby', [...new Set([...(field.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean), warning.id])].join(' '));
        warning.hidden = fieldValid;
      });
      const confirm = modalFooter.querySelector('[data-modal-confirm]');
      if (confirm) confirm.disabled = !valid;
    };
    requiredFields.forEach((field) => {
      field.addEventListener('input', syncRequiredValidation);
      field.addEventListener('change', syncRequiredValidation);
    });
    syncRequiredValidation();
    requestAnimationFrame(() => { if (currentResolve === resolve) syncRequiredValidation(); });

    modalBackdrop.classList.remove('hidden');
    modalBackdrop.setAttribute('aria-hidden', 'false');
    document.dispatchEvent(new CustomEvent('br:modal-opened', { detail: { title, body: modalBody } }));
    requestAnimationFrame(() => {
      const firstField = modalBody.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [autofocus]');
      const firstAction = modalFooter.querySelector('button:not([disabled])');
      (firstField || firstAction || modalDialog).focus();
    });
  });
}

export function closeModal(result = false) {
  if (!modalBackdrop) return;
  modalBackdrop.classList.add('hidden');
  modalBackdrop.setAttribute('aria-hidden', 'true');
  const resolve = currentResolve;
  currentResolve = null;
  if (resolve) document.dispatchEvent(new CustomEvent('br:modal-closed', { detail: { title: modalTitle?.textContent || '', result } }));
  resolve?.(result);
  const focusTarget = previousFocus;
  previousFocus = null;
  if (focusTarget instanceof HTMLElement && focusTarget.isConnected) focusTarget.focus();
}

// Confirmation dialog: returns true if confirmed, false if cancelled
export function confirmModal({ title = 'Confirm action', message = 'Are you sure?', danger = false, confirmLabel = 'Confirm', cancelLabel = 'Cancel' } = {}) {
  const messageElement = document.createElement('p');
  messageElement.style.margin = '0 0 1rem 0';
  messageElement.textContent = String(message ?? '');
  return openModal(title, messageElement, [
    { text: cancelLabel, class: 'btn-outline', value: false },
    { text: confirmLabel, class: 'btn-primary', value: true, danger },
  ]);
}

// Close when clicking backdrop
if (modalBackdrop) {
  modalBackdrop.querySelector('.btn-modal-close')?.addEventListener('click', () => closeModal(false));
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeModal();
  });
}

// Keep keyboard focus inside the open dialog and return it to the opener when closed.
document.addEventListener('keydown', (e) => {
  if (!modalBackdrop || modalBackdrop.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeModal(false);
    return;
  }
  if (e.key !== 'Tab' || !modalDialog) return;
  const focusable = Array.from(modalDialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter((node) => node.offsetParent !== null);
  if (!focusable.length) {
    e.preventDefault();
    modalDialog.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && (document.activeElement === first || !modalDialog.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !modalDialog.contains(document.activeElement))) {
    e.preventDefault();
    first.focus();
  }
});
