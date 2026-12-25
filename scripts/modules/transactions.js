import { api, openModal, confirmModal, escapeHtml, showToast } from '../portal-context.js?v=9';
import { statusBadge } from '../status-badge.js?v=1';
import { createPager } from '../pagination.js?v=1';
import { setRowsLoading } from '../loading.js?v=3';

const pager = createPager({
  bottom: 'transactions-bottom-pagination', top: 'transactions-top-pagination',
  noun: 'transactions', label: 'Transaction pages', onChange: () => renderTransactions(),
});
let query = '';
let status = '';
let loading = false;
let renderQueued = false;
let role = 'patient';
let lastRows = [];
let focusId = 0; // transaction to open from a notification

const money = (value, currency = 'PHP') => {
  const amount = Number(value) || 0;
  try { return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(amount); }
  catch { return currency + ' ' + amount.toFixed(2); }
};

export async function renderTransactions() {
  const tbody = document.getElementById('transactions-tbody');
  if (!tbody) return;
  if (loading) { renderQueued = true; return; }
  loading = true;
  renderQueued = false;
  const rowsLoaded = setRowsLoading(tbody, 11, 'Loading transactions…');
  try {
    const params = new URLSearchParams(pager.params());
    if (query) params.set('q', query);
    if (status) params.set('status', status);
    const from = document.getElementById('transactions-date-from')?.value || '';
    const to = document.getElementById('transactions-date-to')?.value || '';
    if (from) params.set('date_from', from);
    if (to) params.set('date_to', to);
    if (focusId) params.set('focus_id', String(focusId));
    focusId = 0;
    const result = await api.get('transactions/list.php?' + params.toString());
    rowsLoaded();
    if (!result.success) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-cell">' + escapeHtml(result.message || 'Could not load transactions.') + '</td></tr>';
      pager.update(null);
      showToast(result.message || 'Could not load transactions.', 'error');
      return;
    }
    const rows = result.data || [];
    lastRows = rows;
    if (pager.update(result.meta?.pagination, rows.length)) return;
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="11" class="empty-cell">No transactions match these filters. A visit invoice is created when an appointment is completed.</td></tr>';
      return;
    }
    const rowBase = pager.offset();
    tbody.innerHTML = rows.map((row, index) => {
      const cancel = row.status === 'Cancelled';
      // Paid invoices may still need authorized add-ons; server validation
      // prevents the revised total from dropping below money already received.
      const actions = '<div class="action-links">' +
        '<button type="button" class="action-link action-link--blue" data-tx-edit="' + Number(row.id) + '"' + (cancel ? ' disabled' : '') + '>Charges</button>' +
        '<button type="button" class="action-link action-link--teal" data-tx-pay="' + Number(row.id) + '"' + (cancel || row.status === 'Paid' ? ' disabled' : '') + '>Record payment</button>' +
        '<button type="button" class="action-link action-link--gray" data-tx-history="' + Number(row.id) + '">History</button>' +
        '</div>';
      return '<tr data-focus-key="transaction-' + Number(row.id) + '">' +
        '<td class="row-num">' + (rowBase + index + 1) + '</td>' +
        '<td><button type="button" class="text-link-button transaction-patient-link" data-patient-profile="' + Number(row.patient_id) + '">' + escapeHtml(row.patient_name || '—') + '</button><div class="text-sub">' + escapeHtml(row.appointment_date || '—') + (row.time_slot ? ' · ' + escapeHtml(row.time_slot) : '') + ' · #'+ Number(row.appointment_id) + '</div></td>' +
        '<td><button type="button" class="text-link-button transaction-service-link" data-tx-service="' + Number(row.id) + '">' + escapeHtml(row.service_name || '—') + '</button>' + (row.visit_type ? '<div class="text-sub">' + escapeHtml(row.visit_type) + '</div>' : '') + '</td>' +
        '<td>' + money(row.base_amount, row.currency) + '</td>' +
        '<td>' + money(row.addons_total, row.currency) + '</td>' +
        '<td>' + money(row.discount_amount, row.currency) + (row.discount_reason ? '<div class="text-sub">' + escapeHtml(row.discount_reason) + '</div>' : '') + '</td>' +
        '<td><strong>' + money(row.total_amount, row.currency) + '</strong></td>' +
        '<td>' + money(row.amount_paid, row.currency) + '</td>' +
        '<td><strong>' + money(row.balance_due, row.currency) + '</strong></td>' +
        '<td>' + statusBadge(row.status) + '</td>' +
        '<td class="transaction-actions">' + actions + '</td></tr>';
    }).join('');
  } finally {
    loading = false;
    if (renderQueued) { renderQueued = false; renderTransactions(); }
  }
}

async function showServiceDetails(transactionId) {
  const item = lastRows.find((entry) => Number(entry.id) === transactionId);
  if (!item) { showToast('Could not load this service.', 'error'); return; }
  const details = [
    ['Service', item.service_name || '—'],
    ['Description', item.service_description || 'Service description is not available.'],
    ['Duration', item.service_duration_minutes ? item.service_duration_minutes + ' minutes' : 'Not specified'],
    ['Service status', item.service_is_active === null || item.service_is_active === undefined
      ? 'Historical service details'
      : (Number(item.service_is_active) === 1 ? 'Active' : 'Inactive')],
    ['Visit type', item.visit_type || 'Standard visit'],
    ['Recorded base price', money(item.base_amount, item.currency)],
  ];
  const body = '<dl class="patient-profile-modal-list">' + details.map(([label, value]) =>
    '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(String(value)) + '</dd></div>'
  ).join('') + '</dl>';
  await openModal('Service details', body, [{ text: 'Close', class: 'btn-outline', value: false }]);
}

async function editTransaction(id) {
  const item = lastRows.find((entry) => Number(entry.id) === id);
  if (!item) { showToast('Could not load this transaction.', 'error'); return; }
  const addonRes = await api.get('transactions/addons.php?service_id=' + encodeURIComponent(item.service_id || ''));
  if (!addonRes.success) { showToast(addonRes.message || 'Could not load add-ons.', 'error'); return; }
  const selectedRes = await api.get('transactions/list.php?addons_for=' + id);
  const selectedRows = selectedRes.success ? (selectedRes.data || []) : [];
  const selected = selectedRows.map((a) => Number(a.addon_id)).filter((id) => id > 0);
  const activeAddons = addonRes.data || [];
  const activeIds = activeAddons.map((addon) => Number(addon.id));
  const addonHtml = activeAddons.map((addon) => '<label class="transaction-addon-option"><input type="checkbox" value="' + Number(addon.id) + '"' + (selected.includes(Number(addon.id)) ? ' checked' : '') + '> <span>' + escapeHtml(addon.name) + '</span><strong>' + money(addon.amount, item.currency) + '</strong></label>').join('') +
    selectedRows.filter((addon) => !addon.addon_id || !activeIds.includes(Number(addon.addon_id))).map((addon) =>
      '<div class="transaction-addon-option is-retained"><span>' + escapeHtml(addon.name_snapshot || 'Retained add-on') + ' <small>(historical price retained)</small></span><strong>' + money(addon.amount, item.currency) + '</strong></div>'
    ).join('');
  const result = openModal('Adjust transaction charges',
    '<p class="text-sub">' + escapeHtml(item.service_name) + ' base: <strong>' + money(item.base_amount, item.currency) + '</strong></p>' +
    '<fieldset class="transaction-addon-list"><legend>Optional add-ons</legend>' + (addonHtml || '<p class="text-sub">No active add-ons are configured for this service.</p>') + '</fieldset>' +
    '<div class="form-group"><label for="tx-discount">Discount amount (' + escapeHtml(item.currency || 'PHP') + ')</label><input id="tx-discount" type="number" min="0" max="1000000" step="0.01" value="' + Number(item.discount_amount || 0) + '"></div>' +
    '<div class="form-group"><label for="tx-discount-reason">Discount reason</label><input id="tx-discount-reason" maxlength="255" value="' + escapeHtml(item.discount_reason || '') + '" placeholder="Required when discount is above zero"></div>' +
    '<p class="field-hint">Discounts cannot exceed the base price plus selected add-ons. Existing received payments cannot be overrun by lowering the total.</p>',
    [{ text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Save charges', class: 'btn-primary', value: true }]);
  if (!await result) return;
  const addonIds = [...document.querySelectorAll('.transaction-addon-list input:checked')].map((input) => Number(input.value));
  const response = await api.patch('transactions/update.php', {
    action: 'update', transaction_id: id, addon_ids: addonIds,
    discount_amount: document.getElementById('tx-discount')?.value || '0',
    discount_reason: document.getElementById('tx-discount-reason')?.value || '',
  });
  if (!response.success) { showToast(response.message || 'Could not update charges.', 'error'); return; }
  showToast('Transaction charges updated.');
  await renderTransactions();
}

async function recordPayment(id) {
  const methodOptions = ['Cash', 'Card', 'E-Wallet', 'Bank Transfer'].map((method) => '<option>' + method + '</option>').join('');
  const result = await openModal('Record payment',
    '<form id="tx-payment-form"><div class="form-group"><label for="tx-payment-amount">Amount received (PHP) <span class="req">*</span></label><input id="tx-payment-amount" type="number" min="0.01" step="0.01" required></div>' +
    '<div class="form-group"><label for="tx-payment-method">Payment method <span class="req">*</span></label><select id="tx-payment-method">' + methodOptions + '</select></div>' +
    '<div class="form-group"><label for="tx-payment-date">Date received</label><input id="tx-payment-date" type="datetime-local"></div>' +
    '<div class="form-group" id="tx-reference-wrap"><label for="tx-reference">Reference details <span class="req">*</span></label><input id="tx-reference" maxlength="255" placeholder="Reference or receipt number"></div>' +
    '<p class="field-hint">Recording a payment means clinic staff have verified receipt. E-wallet, card, and transfer references are encrypted at rest.</p></form>',
    [{ text: 'Cancel', class: 'btn-outline', value: false }, { text: 'Record received payment', class: 'btn-primary', value: () => {
      const form = document.getElementById('tx-payment-form');
      if (!form?.reportValidity()) return false;
      return {
        amount: document.getElementById('tx-payment-amount')?.value || '',
        method: document.getElementById('tx-payment-method')?.value || '',
        paid_at: document.getElementById('tx-payment-date')?.value || '',
        reference_details: document.getElementById('tx-reference')?.value || '',
      };
    } }]);
  document.getElementById('tx-payment-method')?.addEventListener('change', (event) => {
    const needsRef = event.target.value !== 'Cash';
    const input = document.getElementById('tx-reference');
    const wrap = document.getElementById('tx-reference-wrap');
    if (input) input.required = needsRef;
    if (wrap) wrap.classList.toggle('hidden', !needsRef);
  });
  const method = document.getElementById('tx-payment-method');
  if (method) method.dispatchEvent(new Event('change'));
  if (!result) return;
  const response = await api.patch('transactions/update.php', {
    action: 'payment', transaction_id: id,
    ...result,
  });
  if (!response.success) { showToast(response.message || 'Could not record payment.', 'error'); return; }
  showToast('Payment recorded and balance updated.');
  await renderTransactions();
}

async function paymentHistory(id) {
  const result = await api.get('transactions/list.php?history_id=' + encodeURIComponent(id));
  if (!result.success) { showToast(result.message || 'Could not load payment history.', 'error'); return; }
  const rows = result.data || [];
  const html = rows.length ? '<div class="table-scroll"><table class="data-table"><thead><tr><th>Received</th><th>Amount</th><th>Method</th><th>Reference</th><th>Recorded by</th></tr></thead><tbody>' + rows.map((row) =>
    '<tr><td>' + escapeHtml(row.paid_at || '—') + '</td><td>' + money(row.amount) + '</td><td>' + escapeHtml(row.method) + '</td><td>' + escapeHtml(row.reference_details || '—') + '</td><td>' + escapeHtml(row.recorded_by || '—') + '</td></tr>'
  ).join('') + '</tbody></table></div>' : '<p>No payments have been recorded for this transaction.</p>';
  await openModal('Payment history', html, [{ text: 'Close', class: 'btn-primary', value: false }]);
}

async function manageAddons() {
  if (role !== 'super-admin') return;
  const [addonsRes, servicesRes] = await Promise.all([api.get('transactions/addons.php'), api.get('services/list.php')]);
  if (!addonsRes.success || !servicesRes.success) { showToast('Could not load add-on settings.', 'error'); return; }
  const serviceOptions = '<option value="">All services</option>' + (servicesRes.data || []).map((s) => '<option value="' + Number(s.id) + '">' + escapeHtml(s.service_name) + '</option>').join('');
  const rows = (addonsRes.data || []).map((addon) => '<li class="transaction-addon-admin"><span>' + escapeHtml(addon.name) + ' · ' + money(addon.amount) + (addon.service_id ? ' · service #' + Number(addon.service_id) : ' · any service') + '</span><button type="button" class="btn btn-sm btn-outline" data-addon-id="' + Number(addon.id) + '" data-addon-active="0">Deactivate</button></li>').join('') || '<li>No active add-ons.</li>';
  const modal = openModal('Manage service add-ons',
    '<p class="field-hint">An add-on can be scoped to one service or made available across services. Deactivate and recreate it when its price changes so past transactions keep their snapshots.</p>' +
    '<ul class="transaction-addon-admin-list">' + rows + '</ul>' +
    '<form id="tx-addon-form"><div class="form-group"><label for="tx-addon-name">Add-on name</label><input id="tx-addon-name" maxlength="120" required placeholder="e.g. X-ray"></div>' +
    '<div class="form-group"><label for="tx-addon-amount">Price (PHP)</label><input id="tx-addon-amount" type="number" min="0" step="0.01" required></div>' +
    '<div class="form-group"><label for="tx-addon-service">Service</label><select id="tx-addon-service">' + serviceOptions + '</select></div></form>',
    [{ text: 'Close', class: 'btn-outline', value: false }, { text: 'Add add-on', class: 'btn-primary', value: 'add' }]);
  document.querySelectorAll('[data-addon-id]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    const response = await api.patch('transactions/addons.php', { id: Number(button.dataset.addonId), is_active: false });
    if (!response.success) { button.disabled = false; showToast(response.message || 'Could not deactivate add-on.', 'error'); return; }
    showToast('Add-on deactivated.');
    document.querySelector('.btn-modal-close')?.click();
    await manageAddons();
  }));
  if (await modal !== 'add') return;
  const form = document.getElementById('tx-addon-form');
  if (form && !form.reportValidity()) return;
  const response = await api.post('transactions/addons.php', {
    name: document.getElementById('tx-addon-name')?.value.trim(),
    amount: document.getElementById('tx-addon-amount')?.value,
    service_id: document.getElementById('tx-addon-service')?.value || null,
  });
  if (!response.success) { showToast(response.message || 'Could not add this option.', 'error'); return; }
  showToast('Add-on added.');
}

/** Clear the filters and load the page that holds this transaction (notification click). */
export async function focusTransaction(id) {
  query = '';
  status = '';
  ['transactions-search', 'transactions-status', 'transactions-date-from', 'transactions-date-to'].forEach((fieldId) => {
    const field = document.getElementById(fieldId);
    if (field) field.value = '';
  });
  pager.reset();
  focusId = Number(id) || 0;
  await renderTransactions();
}

export function initTransactions({ getRole }) {
  role = getRole();
  let searchTimer;
  document.getElementById('transactions-search')?.addEventListener('input', (event) => {
    query = event.target.value.trim(); pager.reset(); clearTimeout(searchTimer); searchTimer = setTimeout(renderTransactions, 180);
  });
  document.getElementById('transactions-status')?.addEventListener('change', (event) => {
    status = event.target.value; pager.reset(); renderTransactions();
  });
  ['transactions-date-from', 'transactions-date-to'].forEach((id) =>
    document.getElementById(id)?.addEventListener('change', () => { pager.reset(); renderTransactions(); }));
  document.getElementById('btn-manage-transaction-addons')?.addEventListener('click', manageAddons);
  if (role !== 'super-admin') document.getElementById('btn-manage-transaction-addons')?.remove();
  document.getElementById('transactions-tbody')?.addEventListener('click', async (event) => {
    const service = event.target.closest('[data-tx-service]');
    const edit = event.target.closest('[data-tx-edit]');
    const pay = event.target.closest('[data-tx-pay]');
    const history = event.target.closest('[data-tx-history]');
    if (service) { await showServiceDetails(Number(service.dataset.txService)); return; }
    if (edit) await editTransaction(Number(edit.dataset.txEdit));
    if (pay) await recordPayment(Number(pay.dataset.txPay));
    if (history) await paymentHistory(Number(history.dataset.txHistory));
  });
}
