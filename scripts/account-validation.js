// scripts/account-validation.js - Sign Up / account editor field rules.
// Mirrors includes/account_validation.php so the browser and the server
// accept and reject exactly the same input. Each check returns an error
// message, or '' when the value is valid.

const NAME_ALLOWED = /^[\p{L}\p{M} .'’-]+$/u;

export function nameError(value, label, maxLength) {
  const text = String(value || '').trim();
  if (!text) return label + ' is required.';
  const length = [...text].length;
  if (length < 2 || length > maxLength) return label + ' must be 2 to ' + maxLength + ' characters.';
  if (!NAME_ALLOWED.test(text)) return label + " can only use letters, spaces, hyphens (-), apostrophes (') and periods (.).";
  if (!/\p{L}/u.test(text)) return label + ' must contain letters.';
  return '';
}

export function phoneError(value, label) {
  const text = String(value || '').trim();
  if (!text) return label + ' is required.';
  if (!/^[0-9]{11}$/.test(text)) return label + ' must be exactly 11 digits (numbers only).';
  return '';
}

export function emailError(value) {
  const text = String(value || '').trim();
  if (!text) return 'Email address is required.';
  if (!/^[^@\s]+@[^@\s]+$/.test(text) || !/^[^@\s]+@(gmail|yahoo)\.com$/i.test(text)) {
    return 'Use a complete Gmail or Yahoo address (ending in @gmail.com or @yahoo.com).';
  }
  return '';
}

/** MM/DD/YYYY -> { error, iso } where iso is YYYY-MM-DD when valid. */
export function dobCheck(value) {
  const text = String(value || '').trim();
  if (!text) return { error: 'Date of birth is required.', iso: '' };
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!match) return { error: 'Enter the date of birth as MM/DD/YYYY.', iso: '' };
  const [, mm, dd, yyyy] = match;
  const month = Number(mm); const day = Number(dd); const year = Number(yyyy);
  const date = new Date(year, month - 1, day);
  if (month < 1 || month > 12 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return { error: 'That date does not exist.', iso: '' };
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (date > today) return { error: 'Date of birth cannot be in the future.', iso: '' };
  const oldest = new Date(today); oldest.setFullYear(today.getFullYear() - 120);
  if (date < oldest) return { error: 'Age cannot be over 120 years.', iso: '' };
  return { error: '', iso: yyyy + '-' + mm + '-' + dd };
}

/** YYYY-MM-DD (stored format) -> MM/DD/YYYY for display in the form. */
export function isoToMdy(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  return match ? match[2] + '/' + match[3] + '/' + match[1] : String(value || '');
}

/** Digits only, at most maxDigits, whether typed or pasted. */
export function bindDigitsOnly(input, maxDigits = 11) {
  if (!input) return;
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('maxlength', String(maxDigits));
  // Typed or pasted text: drop letters and symbols, keep the digits (so a
  // pasted "0917-123-4567" becomes 09171234567), never beyond maxDigits.
  const insertDigits = (event, text) => {
    if (!/\D/.test(text)) return;
    event.preventDefault();
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const room = maxDigits - (input.value.length - (end - start));
    const digits = text.replace(/\D/g, '').slice(0, Math.max(0, room));
    if (!digits) return;
    input.setRangeText(digits, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.addEventListener('beforeinput', (event) => {
    if (event.inputType && event.inputType.startsWith('insert') && typeof event.data === 'string') insertDigits(event, event.data);
  });
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') ?? '';
    insertDigits(event, text);
  });
  input.addEventListener('input', () => {
    const clean = input.value.replace(/\D/g, '').slice(0, maxDigits);
    if (clean !== input.value) input.value = clean;
  });
}

/** Type digits; slashes appear automatically as MM/DD/YYYY (10 characters max). */
export function bindDobMask(input) {
  if (!input) return;
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('maxlength', '10');
  input.setAttribute('placeholder', 'MM/DD/YYYY');
  input.addEventListener('input', (event) => {
    const deleting = typeof event.inputType === 'string' && event.inputType.startsWith('delete');
    const digits = input.value.replace(/\D/g, '').slice(0, 8);
    let formatted = digits.slice(0, 2);
    if (digits.length > 2 || (!deleting && digits.length === 2)) formatted += '/' + digits.slice(2, 4);
    if (digits.length > 4 || (!deleting && digits.length === 4)) formatted += '/' + digits.slice(4, 8);
    if (formatted !== input.value) input.value = formatted;
  });
}
