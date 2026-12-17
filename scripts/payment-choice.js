// scripts/payment-choice.js - Payment method as selectable cards (standard checkout style).
// The original <select> stays in the form, visually hidden, so all existing
// booking logic (drafts, validation, summary, E-wallet fields) keeps working.

const CHOICES = {
  Cash: {
    title: 'Cash',
    text: 'Pay at the clinic on the day of your visit.',
    icon: '<rect x="2" y="6" width="20" height="12" rx="2"></rect><circle cx="12" cy="12" r="2.5"></circle><path d="M6 10v4M18 10v4"></path>',
  },
  Card: {
    title: 'Debit or credit card',
    text: 'Pay by card at the clinic.',
    icon: '<rect x="2" y="5" width="20" height="14" rx="2"></rect><path d="M2 10h20M6 15h4"></path>',
  },
  'E-Wallet': {
    title: 'E-wallet',
    text: 'GCash or Maya.',
    icon: '<rect x="6" y="2" width="12" height="20" rx="2.5"></rect><path d="M11 18h2"></path>',
  },
  'Bank Transfer': {
    title: 'Bank transfer',
    text: 'Transfer to the clinic\'s bank account.',
    icon: '<path d="M3 10h18L12 4 3 10z"></path><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"></path>',
  },
};

export function enhancePaymentChoice(selectId) {
  const select = document.getElementById(selectId);
  if (!select || select.dataset.paymentChoice === '1') return;
  select.dataset.paymentChoice = '1';
  const name = selectId + '-choice';

  const group = document.createElement('div');
  group.className = 'pay-choice';
  group.setAttribute('role', 'radiogroup');
  const label = document.querySelector('label[for="' + selectId + '"]');
  if (label) {
    if (!label.id) label.id = selectId + '-label';
    group.setAttribute('aria-labelledby', label.id);
    label.removeAttribute('for'); // the cards, not the hidden select, are the control now
  }

  group.innerHTML = [...select.options].map((option) => {
    const info = CHOICES[option.value] || { title: option.textContent, text: '', icon: '' };
    return '<label class="pay-choice__card">' +
      '<input type="radio" class="pay-choice__input" name="' + name + '" value="' + option.value + '">' +
      '<span class="pay-choice__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + info.icon + '</svg></span>' +
      '<span class="pay-choice__copy"><strong>' + info.title + '</strong><span>' + info.text + '</span></span>' +
      '<span class="pay-choice__check" aria-hidden="true"></span>' +
      '</label>';
  }).join('');

  select.classList.add('pay-choice__native');
  select.setAttribute('aria-hidden', 'true');
  select.tabIndex = -1;
  select.insertAdjacentElement('afterend', group);

  const sync = () => {
    group.querySelectorAll('.pay-choice__input').forEach((radio) => {
      radio.checked = radio.value === select.value;
      radio.closest('.pay-choice__card').classList.toggle('is-selected', radio.checked);
    });
  };

  group.addEventListener('change', (event) => {
    const radio = event.target.closest('.pay-choice__input');
    if (!radio) return;
    select.value = radio.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.dispatchEvent(new Event('input', { bubbles: true }));
  });
  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', () => setTimeout(sync, 0));

  // Some code restores a saved draft by setting select.value directly.
  const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', {
    configurable: true,
    get() { return proto.get.call(this); },
    set(value) { proto.set.call(this, value); sync(); },
  });
  sync();
}
