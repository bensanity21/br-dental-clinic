import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.disabled = false;
    this.hidden = false;
    this.isConnected = true;
    this.offsetParent = {};
    this.textContent = '';
    this.classList = {
      values: new Set(),
      add: (name) => this.classList.values.add(name),
      remove: (name) => this.classList.values.delete(name),
      contains: (name) => this.classList.values.has(name),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !this.classList.contains(name) : force;
        if (shouldAdd) this.classList.add(name);
        else this.classList.remove(name);
        return shouldAdd;
      },
    };
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML || '';
  }

  addEventListener(type, listener) {
    const callbacks = this.listeners.get(type) || [];
    callbacks.push(listener);
    this.listeners.set(type, callbacks);
  }

  async click() {
    for (const listener of this.listeners.get('click') || []) {
      await listener({ target: this, preventDefault() {}, stopImmediatePropagation() {} });
    }
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  replaceChildren(...children) {
    this.children = children;
    this._innerHTML = '';
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  querySelector(selector) {
    if (selector === '[data-modal-confirm]') {
      return this.children.find((child) => child.dataset.modalConfirm === 'true') || null;
    }
    if (selector === 'button:not([disabled])') {
      return this.children.find((child) => child.tagName === 'BUTTON' && !child.disabled) || null;
    }
    return null;
  }

  querySelectorAll() {
    return [];
  }

  focus() {}

  closest() {
    return null;
  }
}

const backdrop = new FakeElement();
backdrop.classList.add('hidden');
const dialog = new FakeElement();
const closeButton = new FakeElement('button');
backdrop.querySelector = (selector) => {
  if (selector === '.modal-dialog') return dialog;
  if (selector === '.btn-modal-close') return closeButton;
  return null;
};

const elements = {
  'modal-backdrop': backdrop,
  'modal-title': new FakeElement('h2'),
  'modal-body': new FakeElement(),
  'modal-footer': new FakeElement(),
};

globalThis.Node = FakeElement;
globalThis.HTMLElement = FakeElement;
globalThis.document = {
  activeElement: new FakeElement('button'),
  getElementById: (id) => elements[id] || null,
  createElement: (tag) => new FakeElement(tag),
  addEventListener() {},
};
globalThis.requestAnimationFrame = (callback) => callback();

const { confirmModal, openModal } = await import('../scripts/modal.js');
const { bindPatientAppointmentActions } = await import('../scripts/patient-appointment-actions.js');

test('confirmation messages render HTML and JavaScript payloads as plain text', async () => {
  const payload = '<img src=x onerror=alert(1)><script>alert(2)</script> \');window.__xssTest=1;//';
  const resultPromise = confirmModal({ title: 'Confirm', message: payload });

  assert.equal(elements['modal-title'].textContent, 'Confirm');
  assert.equal(elements['modal-body'].children.length, 1);
  assert.equal(elements['modal-body'].children[0].tagName, 'P');
  assert.equal(elements['modal-body'].children[0].textContent, payload);
  assert.equal(elements['modal-body'].children[0].children.length, 0);
  assert.equal(elements['modal-body'].innerHTML, '');
  assert.equal(elements['modal-body'].children[0].style.margin, '0 0 1rem 0');

  await elements['modal-footer'].children[1].click();
  assert.equal(await resultPromise, true);
});

test('normal confirmation cancel/confirm actions retain their boolean results', async () => {
  const cancelled = confirmModal({ message: 'Cancel this appointment?' });
  assert.equal(elements['modal-body'].children[0].textContent, 'Cancel this appointment?');
  await elements['modal-footer'].children[0].click();
  assert.equal(await cancelled, false);

  const confirmed = confirmModal({ message: 'Save these changes?' });
  await elements['modal-footer'].children[1].click();
  assert.equal(await confirmed, true);
});

test('existing string-template modal bodies and async confirmation actions still work', async () => {
  let submitted = false;
  const resultPromise = openModal('Edit form', '<form><input required></form>', [
    { text: 'Cancel', value: false },
    {
      text: 'Confirm',
      value: async () => {
        submitted = true;
        return true;
      },
    },
  ]);

  assert.equal(elements['modal-body'].innerHTML, '<form><input required></form>');
  await elements['modal-footer'].children[1].click();
  assert.equal(submitted, true);
  assert.equal(await resultPromise, true);
});

test('a modal action can keep the form open after validation or request failure', async () => {
  let valid = false;
  const resultPromise = openModal('Record payment', '<form><input required></form>', [
    { text: 'Cancel', value: false },
    { text: 'Save', value: () => valid },
  ]);
  await elements['modal-footer'].children[1].click();
  assert.equal(backdrop.classList.contains('hidden'), false);
  valid = true;
  await elements['modal-footer'].children[1].click();
  assert.equal(await resultPromise, true);
  assert.equal(backdrop.classList.contains('hidden'), true);
});

test('appointment action delegation dispatches reschedule and cancel callbacks', async () => {
  const tbody = new FakeElement('tbody');
  const calls = [];
  bindPatientAppointmentActions(tbody, {
    reschedule: (...args) => calls.push(['reschedule', ...args]),
    cancel: (...args) => calls.push(['cancel', ...args]),
  });

  const dispatch = async (dataset) => {
    const button = { dataset };
    await tbody.listeners.get('click')[0]({
      target: { closest: () => button },
    });
  };

  await dispatch({
    patientAppointmentAction: 'reschedule',
    appointmentId: '42',
    appointmentDate: '2026-06-12',
  });
  await dispatch({
    patientAppointmentAction: 'cancel',
    appointmentId: '43',
  });
  await dispatch({ patientAppointmentAction: 'cancel', appointmentId: 'bad' });

  assert.deepEqual(calls, [
    ['reschedule', 42, '2026-06-12'],
    ['cancel', 43],
  ]);
});

test('portal appointment markup no longer uses inline handlers', async () => {
  const portal = await readFile(new URL('../scripts/portal.js', import.meta.url), 'utf8');
  const appointments = await readFile(new URL('../scripts/modules/appointments.js', import.meta.url), 'utf8');
  assert.doesNotMatch(portal, /onclick\s*=\s*["']/i);
  assert.doesNotMatch(portal, /onclick="(?:rescheduleApt|cancelApt)\(/i);
  assert.doesNotMatch(appointments, /onclick\s*=\s*["']/i);
  assert.match(appointments, /data-patient-appointment-action="reschedule"/);
  assert.match(appointments, /data-patient-appointment-action="cancel"/);
});
