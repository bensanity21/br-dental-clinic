// scripts/modules/profile.js - patient profile and settings pages.
//
// Extracted from portal.js. Everything is exported so the host router and the
// navigation guard can call it; the module keeps its own profile state instead
// of reaching into the host's module scope.
//
//   initProfile({ getRole, onUserUpdated })
//   await renderPatientProfile()
//   await renderPatientSettings()
//   profileFormIsDirty() / resetProfileEdit()

import { api, showToast, confirmModal, escapeHtml, setLanguage } from '../portal-context.js?v=5';
import { applyAppearance, clampFontScale } from '../appearance.js?v=1';

let profileData = null;
let profileBaseline = null;
let getRole = () => '';
let onUserUpdated = () => {};

const byId = (id) => document.getElementById(id);

/** Format a YYYY-MM-DD string for display, never for input value. */
export function formatPatientDate(value) {
  if (!value) return 'Not available';
  const date = new Date(String(value).slice(0, 10) + 'T00:00:00');
  return Number.isNaN(date.getTime()) ? 'Not available'
    : new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

export function setProfileError(message) {
  const nameError = byId('profile-name-error');
  const phoneError = byId('profile-phone-error');
  if (nameError) nameError.textContent = message?.field === 'name' ? message.text : '';
  if (phoneError) phoneError.textContent = message?.field === 'phone' ? message.text : '';
  byId('profile-fullname')?.setAttribute('aria-invalid', String(message?.field === 'name'));
  byId('profile-phone')?.setAttribute('aria-invalid', String(message?.field === 'phone'));
}

export function profileFormIsDirty() {
  const form = byId('patient-profile-form');
  if (!profileBaseline || !form) return false;
  return byId('profile-fullname')?.value.trim() !== profileBaseline.full_name
    || byId('profile-phone')?.value.trim() !== (profileBaseline.phone_number || '')
    || (byId('profile-emergency')?.value || '').trim() !== (profileBaseline.emergency_contact || '')
    || (byId('profile-emergency-phone')?.value || '').trim() !== (profileBaseline.emergency_contact_phone || '')
    || (byId('profile-address')?.value || '').trim() !== (profileBaseline.home_address || '')
    || (byId('profile-dob')?.value || '').trim() !== (profileBaseline.date_of_birth || '');
}

export function resetProfileEdit() {
  const form = byId('patient-profile-form');
  if (!profileData || !form) return;
  byId('profile-fullname').value = profileData.full_name || '';
  byId('profile-phone').value = profileData.phone_number || '';
  const emergencyField = byId('profile-emergency');
  if (emergencyField) emergencyField.value = profileData.emergency_contact || '';
  const emergencyPhoneField = byId('profile-emergency-phone');
  if (emergencyPhoneField) emergencyPhoneField.value = profileData.emergency_contact_phone || '';
  const addressField = byId('profile-address');
  if (addressField) addressField.value = profileData.home_address || '';
  const dobField = byId('profile-dob');
  if (dobField) dobField.value = profileData.date_of_birth || '';
  setProfileError(null);
  form.classList.add('hidden');
  byId('patient-profile-readonly')?.classList.remove('hidden');
  byId('profile-edit-button')?.classList.remove('hidden');
  const hint = byId('profile-readonly-hint');
  if (hint) hint.textContent = 'View only';
  profileBaseline = {
    full_name: profileData.full_name || '',
    phone_number: profileData.phone_number || '',
    emergency_contact: profileData.emergency_contact || '',
    emergency_contact_phone: profileData.emergency_contact_phone || '',
    home_address: profileData.home_address || '',
    date_of_birth: profileData.date_of_birth || '',
  };
}

export function displayPatientProfile(profile) {
  profileData = profile;
  const name = profile.full_name || 'Patient';
  byId('patient-profile-name').textContent = name;
  byId('patient-profile-avatar').textContent = name.split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase();
  byId('patient-profile-id').textContent = '#' + String(profile.id);
  byId('profile-display-name').textContent = name;
  byId('profile-display-email').textContent = profile.email || 'Not provided';
  byId('profile-display-phone').textContent = profile.phone_number || 'Not provided';
  byId('profile-display-emergency-name').textContent = profile.emergency_contact || 'Not provided';
  byId('profile-display-emergency-phone').textContent = profile.emergency_contact_phone || 'Not provided';
  byId('profile-display-address').textContent = profile.home_address || 'Not provided';
  const dobDisplay = byId('profile-display-dob');
  if (dobDisplay) {
    if (profile.date_of_birth) {
      const born = new Date(profile.date_of_birth + 'T00:00:00');
      const age = Math.floor((Date.now() - born.getTime()) / 31557600000);
      dobDisplay.textContent = profile.date_of_birth + (Number.isFinite(age) && age >= 0 ? ' · ' + age + ' years old' : '');
    } else {
      dobDisplay.textContent = 'Not provided';
    }
  }
  byId('profile-display-created').textContent = formatPatientDate(profile.created_at);
  byId('profile-completed-count').textContent = String(Number(profile.completed_appointments) || 0);
  const next = profile.next_appointment;
  byId('profile-next-appointment').textContent = next
    ? formatPatientDate(next.appointment_date) + ' · ' + (next.time_slot || '')
    : 'No upcoming appointment';
  byId('profile-next-service').textContent = next ? (next.service_name + ' · ' + next.status) : '';
  byId('profile-fullname').value = name;
  byId('profile-email').value = profile.email || '';
  byId('profile-phone').value = profile.phone_number || '';
  const emergencyInput = byId('profile-emergency');
  if (emergencyInput) emergencyInput.value = profile.emergency_contact || '';
  const emergencyPhoneInput = byId('profile-emergency-phone');
  if (emergencyPhoneInput) emergencyPhoneInput.value = profile.emergency_contact_phone || '';
  const addressInput = byId('profile-address');
  if (addressInput) addressInput.value = profile.home_address || '';
  const dobInput = byId('profile-dob');
  if (dobInput) dobInput.value = profile.date_of_birth || '';
  byId('settings-account-email').value = profile.email || '';
  onUserUpdated({ full_name: name, email: profile.email || '' });
  resetProfileEdit();
}

export async function renderPatientProfile() {
  const state = byId('patient-profile-state');
  const content = byId('patient-profile-content');
  const error = byId('patient-profile-error');
  state?.classList.remove('hidden');
  if (state) state.textContent = 'Loading your profile…';
  content?.classList.add('hidden');
  error?.classList.add('hidden');
  const res = await api.get('auth/profile.php');
  if (!res.success || !res.data) {
    state?.classList.add('hidden');
    error?.classList.remove('hidden');
    return;
  }
  displayPatientProfile(res.data);
  state?.classList.add('hidden');
  content?.classList.remove('hidden');
  renderProfileHistory();
  const edit = byId('profile-edit-button');
  if (edit) edit.disabled = false;
}

async function renderProfileHistory() {
  const tbody = byId('profile-history-tbody');
  if (!tbody) return;
  const res = await api.get('appointments/mine.php');
  if (!res.success) { tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Failed to load appointments.</td></tr>'; return; }
  const rows = (res.data || []).slice(0, 5);
  tbody.innerHTML = rows.length ? rows.map((a) => {
    const status = a.status || 'Pending';
    return '<tr><td>' + escapeHtml(formatPatientDate(a.appointment_date)) + '</td>' +
      '<td>' + escapeHtml(a.service_name || '') + '</td>' +
      '<td>' + escapeHtml(a.dentist_name || '') + '</td>' +
      '<td><span class="status-tag status-' + escapeHtml(status.toLowerCase()) + '">' + escapeHtml(status) + '</span></td></tr>';
  }).join('') : '<tr><td colspan="4" class="empty-cell">No appointments found.</td></tr>';
}

export async function renderPatientSettings() {
  const state = byId('patient-settings-state');
  const content = byId('patient-settings-content');
  const error = byId('patient-settings-error');
  state?.classList.remove('hidden');
  if (state) state.textContent = 'Loading your settings…';
  content?.classList.add('hidden');
  error?.classList.add('hidden');
  const [profileRes, preferenceRes, languageRes, appearanceRes] = await Promise.all([
    api.get('auth/profile.php'),
    api.get('preferences/notifications.php'),
    api.get('preferences/language.php'),
    api.get('preferences/appearance.php'),
  ]);
  if (!profileRes.success || !preferenceRes.success) {
    state?.classList.add('hidden');
    error?.classList.remove('hidden');
    return;
  }
  byId('settings-account-email').value = profileRes.data.email || '';
  const toggle = byId('patient-inapp-notifications');
  if (toggle) toggle.checked = Boolean(preferenceRes.data.in_app_enabled);
  const languageSelect = byId('patient-language-select');
  if (languageSelect) languageSelect.value = languageRes.success ? languageRes.data.language_preference : 'en';

  const theme = appearanceRes.success ? appearanceRes.data.ui_theme : 'light';
  const scale = clampFontScale(appearanceRes.success ? appearanceRes.data.ui_font_scale : 1);
  applyAppearance({ ui_theme: theme, ui_font_scale: scale });
  const darkToggle = byId('patient-dark-mode');
  if (darkToggle) darkToggle.checked = theme === 'dark';
  const fontInput = byId('patient-font-scale');
  const fontLabel = byId('font-scale-label');
  const fontPct = Math.round(scale * 100);
  if (fontInput) {
    fontInput.value = String(fontPct);
    fontInput.setAttribute('aria-valuenow', String(fontPct));
  }
  if (fontLabel) fontLabel.textContent = fontPct + '%';

  state?.classList.add('hidden');
  content?.classList.remove('hidden');
}

/** Wire the profile + settings pages once the shell has rendered. */
export function initProfile(context = {}) {
  getRole = typeof context.getRole === 'function' ? context.getRole : () => '';
  onUserUpdated = typeof context.onUserUpdated === 'function' ? context.onUserUpdated : () => {};

  const form = byId('patient-profile-form');

  byId('profile-edit-button')?.addEventListener('click', () => {
    profileBaseline = {
      full_name: profileData?.full_name || '',
      phone_number: profileData?.phone_number || '',
      emergency_contact: profileData?.emergency_contact || '',
      emergency_contact_phone: profileData?.emergency_contact_phone || '',
      home_address: profileData?.home_address || '',
      date_of_birth: profileData?.date_of_birth || '',
    };
    byId('patient-profile-readonly')?.classList.add('hidden');
    form?.classList.remove('hidden');
    byId('profile-edit-button').classList.add('hidden');
    const hint = byId('profile-readonly-hint');
    if (hint) hint.textContent = 'Editing';
    byId('profile-fullname')?.focus();
  });

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const fullName = byId('profile-fullname').value.trim();
      const phone = byId('profile-phone').value.trim();
      const emergencyContact = (byId('profile-emergency')?.value || '').trim();
      const emergencyPhone = (byId('profile-emergency-phone')?.value || '').trim();
      const homeAddress = (byId('profile-address')?.value || '').trim();
      const dateOfBirth = (byId('profile-dob')?.value || '').trim();
      setProfileError(null);
      if (fullName.length < 2 || fullName.length > 100) { setProfileError({ field: 'name', text: 'Enter a name between 2 and 100 characters.' }); byId('profile-fullname').focus(); return; }
      const validPhone = (value) => /^\+?[0-9 ()\-\.]{7,20}$/.test(value)
        && value.replace(/\D/g, '').length >= 7 && value.replace(/\D/g, '').length <= 15;
      if (!validPhone(phone)) { setProfileError({ field: 'phone', text: 'Enter a valid phone number.' }); byId('profile-phone').focus(); return; }
      if (emergencyContact.length < 2 || emergencyContact.length > 150 || /[\x00-\x1F\x7F]/.test(emergencyContact)) { showToast('Enter an emergency contact name between 2 and 150 characters.', 'error'); byId('profile-emergency')?.focus(); return; }
      if (!validPhone(emergencyPhone)) { showToast('Enter a valid emergency contact phone number.', 'error'); byId('profile-emergency-phone')?.focus(); return; }
      if (homeAddress.length < 5 || homeAddress.length > 255 || /[\x00-\x1F\x7F]/.test(homeAddress)) { showToast('Enter a complete address between 5 and 255 characters.', 'error'); byId('profile-address')?.focus(); return; }
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) ? new Date(dateOfBirth + 'T00:00:00') : null;
      const normalized = parsed && !Number.isNaN(parsed.getTime())
        ? [parsed.getFullYear(), String(parsed.getMonth() + 1).padStart(2, '0'), String(parsed.getDate()).padStart(2, '0')].join('-')
        : '';
      const today = new Date();
      const todayText = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
      if (!normalized || normalized !== dateOfBirth || dateOfBirth > todayText) {
        showToast('Enter a valid date of birth that is not in the future.', 'error');
        byId('profile-dob')?.focus();
        return;
      }
      const confirmed = await confirmModal({ title: 'Save Profile Changes', message: 'Save these changes to your profile?' });
      if (!confirmed) return;
      const save = byId('profile-save-button');
      if (save) save.disabled = true;
      const res = await api.patch('auth/profile.php', {
        full_name: fullName,
        phone_number: phone,
        emergency_contact: emergencyContact,
        emergency_contact_phone: emergencyPhone,
        home_address: homeAddress,
        date_of_birth: dateOfBirth,
      });
      if (save) save.disabled = false;
      if (!res.success) { showToast(res.message || 'Profile update failed.', 'error'); return; }
      profileData.full_name = res.data.full_name;
      profileData.phone_number = res.data.phone_number;
      profileData.emergency_contact = res.data.emergency_contact;
      profileData.emergency_contact_phone = res.data.emergency_contact_phone;
      profileData.home_address = res.data.home_address;
      profileData.date_of_birth = res.data.date_of_birth;
      displayPatientProfile(profileData);
      showToast('Profile updated successfully.');
    });

    byId('profile-cancel-button')?.addEventListener('click', async () => {
      if (profileFormIsDirty()) {
        const discard = await confirmModal({ title: 'Discard Profile Changes?', message: 'Discard your unsaved profile changes?', danger: true });
        if (!discard) return;
      }
      resetProfileEdit();
    });
  }

  byId('profile-retry-button')?.addEventListener('click', renderPatientProfile);
  byId('settings-retry-button')?.addEventListener('click', renderPatientSettings);

  byId('language-preference-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const select = byId('patient-language-select');
    const saveButton = byId('language-preference-submit');
    const status = byId('language-preference-status');
    const language = select?.value;
    if (!['en', 'fil'].includes(language)) {
      if (status) status.textContent = 'Choose a valid language.';
      return;
    }
    if (saveButton) saveButton.disabled = true;
    if (status) status.textContent = 'Saving…';
    const result = await api.patch('preferences/language.php', { language_preference: language });
    if (saveButton) saveButton.disabled = false;
    if (!result.success) {
      if (status) status.textContent = 'Could not save your language preference. Please try again.';
      showToast(result.message || 'Could not save your language preference. Please try again.', 'error');
      return;
    }
    setLanguage(result.data.language_preference);
    if (status) status.textContent = 'Language preference saved.';
    showToast('Language preference saved.');
  });

  // Display: live preview while dragging/toggling; persist on Save.
  const fontInput = byId('patient-font-scale');
  const fontLabel = byId('font-scale-label');
  const darkToggle = byId('patient-dark-mode');
  const syncDisplayPreview = () => {
    const pct = Number(fontInput?.value || 100);
    const scale = clampFontScale(pct / 100);
    if (fontLabel) fontLabel.textContent = Math.round(scale * 100) + '%';
    if (fontInput) fontInput.setAttribute('aria-valuenow', String(Math.round(scale * 100)));
    applyAppearance({
      ui_theme: darkToggle?.checked ? 'dark' : 'light',
      ui_font_scale: scale,
    });
  };
  fontInput?.addEventListener('input', syncDisplayPreview);
  darkToggle?.addEventListener('change', syncDisplayPreview);

  byId('appearance-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const pct = Number(fontInput?.value || 100);
    const scale = clampFontScale(pct / 100);
    const theme = darkToggle?.checked ? 'dark' : 'light';
    const saveButton = byId('appearance-submit');
    const status = byId('appearance-status');
    if (saveButton) saveButton.disabled = true;
    if (status) status.textContent = 'Saving…';
    const result = await api.patch('preferences/appearance.php', {
      ui_theme: theme,
      ui_font_scale: scale,
    });
    if (saveButton) saveButton.disabled = false;
    if (!result.success) {
      if (status) status.textContent = 'Could not save display settings.';
      showToast(result.message || 'Could not save display settings.', 'error');
      return;
    }
    applyAppearance(result.data);
    if (status) status.textContent = 'Display settings saved.';
    showToast('Display settings saved.');
  });
  byId('patient-inapp-notifications')?.addEventListener('change', async (event) => {
    const toggle = event.currentTarget;
    const requested = toggle.checked;
    toggle.disabled = true;
    const status = byId('notification-preference-status');
    if (status) status.textContent = 'Saving…';
    const result = await api.patch('preferences/notifications.php', { in_app_enabled: requested });
    toggle.disabled = false;
    if (!result.success) {
      toggle.checked = !requested;
      if (status) status.textContent = 'Could not save this preference. Your previous setting is still active.';
      showToast(result.message || 'Could not save notification settings.', 'error');
      return;
    }
    if (status) status.textContent = 'Preference saved.';
    showToast('Notification preference saved.');
  });

  const passwordForm = byId('change-password-form');
  if (passwordForm) passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!passwordForm.reportValidity()) return;
    const currentPassword = byId('curr-password').value;
    const newPassword = byId('new-password').value;
    const confirmPassword = byId('confirm-new-password').value;
    const passwordBytes = new TextEncoder().encode(newPassword).length;
    if (passwordBytes < 12 || passwordBytes > 72) { showToast('New password must be between 12 and 72 characters.', 'error'); return; }
    if (newPassword !== confirmPassword) { showToast('The new passwords do not match.', 'error'); byId('confirm-new-password').focus(); return; }
    if (newPassword === currentPassword) { showToast('Choose a new password different from your current password.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Change Password', message: 'Change your account password?' });
    if (!confirmed) return;
    const submit = byId('settings-password-submit');
    if (submit) submit.disabled = true;
    const res = await api.post('auth/password.php', { current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
    if (submit) submit.disabled = false;
    if (res.success) { showToast('Password changed successfully.'); passwordForm.reset(); }
    else showToast(res.message || 'Password change failed.', 'error');
  });

  const adminPasswordForm = byId('admin-pass-change-form');
  if (adminPasswordForm) adminPasswordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const currentPassword = byId('admin-curr-pass').value;
    const newPassword = byId('admin-new-pass').value;
    const confirmPassword = byId('admin-confirm-pass')?.value || '';
    const passwordBytes = new TextEncoder().encode(newPassword).length;
    if (passwordBytes < 12 || passwordBytes > 72) { showToast('New password must be between 12 and 72 characters.', 'error'); return; }
    if (newPassword !== confirmPassword) { showToast('The new passwords do not match.', 'error'); byId('admin-confirm-pass')?.focus(); return; }
    if (newPassword === currentPassword) { showToast('Choose a new password different from your current password.', 'error'); return; }
    const confirmed = await confirmModal({ title: 'Change Password', message: 'Change your account password?' });
    if (!confirmed) return;
    const res = await api.post('auth/password.php', { current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
    if (res.success) {
      showToast('Password changed.');
      adminPasswordForm.reset();
    } else {
      showToast(res.message || 'Password change failed.', 'error');
    }
  });
}
