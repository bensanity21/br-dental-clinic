// scripts/receipt-view.js - the payment receipt, as shown in the dialog and printed.
//
// Data comes from api/payments/receipt.php (`receipt` block). Only stored
// fields are shown. Printing opens a window holding nothing but the receipt,
// sized for one A4 page and readable in black and white.
import { escapeHtml } from './escape.js';

const RECEIPT_CSS = `
.receipt{--r-ink:#1f2a30;--r-muted:#55636a;--r-line:#d7e2de;--r-teal:#147866;--r-teal-dark:#0f5f51;
  background:#fff;color:var(--r-ink);font:14px/1.5 "Segoe UI",Arial,sans-serif;max-width:760px;margin:0 auto;padding:32px 36px;
  border:1px solid var(--r-line);border-radius:16px;box-shadow:0 1px 2px rgba(15,40,35,.06),0 8px 24px rgba(15,40,35,.06)}
.receipt *{box-sizing:border-box}
.receipt-head{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;padding-bottom:20px;border-bottom:2px solid var(--r-teal)}
.receipt-brand{display:flex;gap:14px;align-items:flex-start;min-width:0}
.receipt-logo{width:56px;height:56px;border-radius:10px;object-fit:cover;flex:none}
.receipt-clinic{margin:0 0 4px;font-size:20px;line-height:1.2;color:var(--r-teal-dark)}
.receipt-brand p,.receipt-meta p{margin:0;color:var(--r-muted);font-size:13px}
.receipt-meta{text-align:right;flex:none}
.receipt-meta .receipt-title{margin:0 0 6px;font-size:18px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--r-ink)}
.receipt-meta strong{color:var(--r-ink)}
.receipt-badge{display:inline-block;margin-top:8px;padding:2px 12px;border:1.5px solid currentColor;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.receipt-badge--paid{color:#0f5f51;background:#e5f3ee}
.receipt-badge--partial,.receipt-badge--open{color:#854d0e;background:#fdf3e0}
.receipt-badge--cancelled{color:#991b1b;background:#fdecec}
.receipt-parties{display:grid;grid-template-columns:1fr 1fr;gap:24px;padding:20px 0}
.receipt-parties h3{margin:0 0 6px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--r-muted)}
.receipt-parties p{margin:0}
.receipt-parties .receipt-strong{font-weight:700}
.receipt-items{width:100%;border-collapse:collapse;margin:4px 0 0}
.receipt-items th{background:#eaf1ef;border-top:1px solid #bfd0ca;border-bottom:1px solid #bfd0ca;padding:8px 10px;font-size:12px;text-align:left;color:var(--r-ink)}
.receipt-items td{padding:10px;border-bottom:1px solid var(--r-line);vertical-align:top}
.receipt-items .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.receipt-totals{margin:16px 0 0 auto;width:min(100%,320px)}
.receipt-totals div{display:flex;justify-content:space-between;gap:16px;padding:4px 0}
.receipt-totals dt{color:var(--r-muted)}
.receipt-totals dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.receipt-totals .receipt-total{border-top:1px solid #96a5a0;margin-top:4px;padding-top:8px;font-weight:700;font-size:16px}
.receipt-totals .receipt-total dt,.receipt-totals .receipt-balance dt{color:var(--r-ink);font-weight:700}
.receipt-totals .receipt-balance{font-weight:700}
.receipt-foot{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;margin-top:36px}
.receipt-sign{min-width:220px}
.receipt-sign-name{display:block;min-height:22px;padding-bottom:4px;border-bottom:1px solid #78828a}
.receipt-sign-label{display:block;margin-top:4px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--r-muted)}
.receipt-thanks{margin:0;text-align:right;color:var(--r-muted);font-size:13px}
.receipt-thanks strong{display:block;color:var(--r-teal-dark);font-size:14px}
@media (max-width:600px){.receipt{padding:20px 16px}.receipt-head{flex-direction:column}.receipt-meta{text-align:left}
  .receipt-parties{grid-template-columns:1fr;gap:14px}.receipt-foot{flex-direction:column;align-items:stretch}.receipt-thanks{text-align:left}
  .receipt-items th:nth-child(2),.receipt-items td:nth-child(2),.receipt-items th:nth-child(3),.receipt-items td:nth-child(3){display:none}}
`;

const PRINT_CSS = `
@page{size:A4;margin:14mm}
html,body{margin:0;background:#fff}
body{-webkit-print-color-adjust:exact;print-color-adjust:exact}
.receipt{border:0;box-shadow:none;border-radius:0;padding:0;max-width:none}
@media print{.receipt{font-size:12.5px}.receipt-items tr{break-inside:avoid}}
`;

const money = (value, currency = 'PHP') => {
  const amount = Number(value) || 0;
  try { return new Intl.NumberFormat('en-PH', { style: 'currency', currency, minimumFractionDigits: 2 }).format(amount); }
  catch { return currency + ' ' + amount.toFixed(2); }
};

function badgeClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'paid') return 'receipt-badge--paid';
  if (s.startsWith('partial')) return 'receipt-badge--partial';
  if (s === 'cancelled') return 'receipt-badge--cancelled';
  return 'receipt-badge--open';
}

/** Put the receipt styles on the page once (for the in-page dialog). */
export function ensureReceiptStyles() {
  if (document.getElementById('receipt-styles')) return;
  const style = document.createElement('style');
  style.id = 'receipt-styles';
  style.textContent = RECEIPT_CSS;
  document.head.appendChild(style);
}

/** Receipt markup from the API data (flat fields + `receipt`). */
export function renderReceiptHtml(data, { logoUrl = 'brand-icon.png' } = {}) {
  const r = data?.receipt;
  if (!r) return '<p>Receipt details are unavailable.</p>';
  const safe = (value) => escapeHtml(String(value ?? ''));
  const cur = r.currency || 'PHP';
  const line = (text, strong = false) => text ? '<p' + (strong ? ' class="receipt-strong"' : '') + '>' + safe(text) + '</p>' : '';
  const items = (r.items || []).map((item) => '<tr><td>' + safe(item.description) + '</td>' +
    '<td class="num">' + Number(item.qty || 1) + '</td><td class="num">' + money(item.price, cur) + '</td><td class="num">' + money(item.amount, cur) + '</td></tr>').join('');
  return '<article class="receipt" aria-label="' + safe(r.title + ' ' + r.number) + '">' +
    '<header class="receipt-head">' +
      '<div class="receipt-brand"><img class="receipt-logo" src="' + safe(logoUrl) + '" alt="' + safe(r.clinic?.name) + ' logo">' +
        '<div><h2 class="receipt-clinic">' + safe(r.clinic?.name) + '</h2>' + line(r.clinic?.address) + (r.clinic?.phone ? '<p>Tel: ' + safe(r.clinic.phone) + '</p>' : '') + '</div></div>' +
      '<div class="receipt-meta"><p class="receipt-title">' + safe(r.title) + '</p>' +
        '<p>Receipt No. <strong>' + safe(r.number) + '</strong></p><p>' + safe(r.issued_at) + '</p>' +
        '<span class="receipt-badge ' + badgeClass(r.status) + '">' + safe(r.status) + '</span></div>' +
    '</header>' +
    '<section class="receipt-parties">' +
      '<div><h3>Billed to</h3>' + line(r.patient?.name, true) + (r.patient?.code ? line('Patient ID: ' + r.patient.code) : '') + line(r.patient?.phone) + line(r.patient?.email) + '</div>' +
      '<div><h3>Visit</h3>' + line([r.visit?.date, r.visit?.time].filter(Boolean).join(' · '), true) + (r.visit?.dentist ? line('Dentist: ' + r.visit.dentist) : '') + line('Appointment #' + Number(r.visit?.appointment_id || 0)) + '</div>' +
    '</section>' +
    '<table class="receipt-items"><thead><tr><th scope="col">Service / item</th><th scope="col" class="num">Qty</th><th scope="col" class="num">Price</th><th scope="col" class="num">Amount</th></tr></thead><tbody>' + items + '</tbody></table>' +
    '<dl class="receipt-totals">' +
      '<div><dt>Subtotal</dt><dd>' + money(r.subtotal, cur) + '</dd></div>' +
      (r.invoice_id ? '<div><dt>Discount' + (r.discount_reason ? ' (' + safe(r.discount_reason) + ')' : '') + '</dt><dd>− ' + money(r.discount, cur) + '</dd></div>' : '') +
      '<div class="receipt-total"><dt>Total</dt><dd>' + money(r.total, cur) + '</dd></div>' +
      '<div><dt>Amount paid</dt><dd>' + money(r.amount_paid, cur) + '</dd></div>' +
      '<div class="receipt-balance"><dt>Balance</dt><dd>' + money(r.balance, cur) + '</dd></div>' +
      '<div><dt>Payment method</dt><dd>' + safe((r.methods || []).join(', ') || '—') + '</dd></div>' +
    '</dl>' +
    '<footer class="receipt-foot"><div class="receipt-sign"><span class="receipt-sign-name">' + safe(r.received_by) + '</span><span class="receipt-sign-label">Received by</span></div>' +
      '<p class="receipt-thanks"><strong>Thank you for trusting ' + safe(r.clinic?.name) + '!</strong>Please keep this receipt for your records.</p></footer>' +
  '</article>';
}

/** Print only the receipt, from a window that holds nothing else. */
export function printReceipt(data) {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return false;
  const logoUrl = new URL('brand-icon.png', document.baseURI).href;
  const title = escapeHtml((data?.receipt?.title || 'Payment Receipt') + ' ' + (data?.receipt?.number || ''));
  printWindow.document.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + title + '</title>' +
    '<style>' + RECEIPT_CSS + PRINT_CSS + '</style></head><body>' + renderReceiptHtml(data, { logoUrl }) +
    '<script>(function(){var img=document.querySelector(".receipt-logo");function go(){window.focus();window.print();}' +
    'if(img&&!img.complete){img.addEventListener("load",go);img.addEventListener("error",go);}else{window.addEventListener("load",go);}})();<\/script></body></html>');
  printWindow.opener = null;
  printWindow.document.close();
  return true;
}

/** Download the receipt PDF made on the server. */
export function downloadReceiptPdf(appointmentId) {
  const link = document.createElement('a');
  link.href = new URL('api/payments/receipt-pdf.php?appointment_id=' + encodeURIComponent(appointmentId), document.baseURI).href;
  link.download = '';
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
