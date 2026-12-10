<?php
// api/payments/receipt-pdf.php - Download a payment receipt as a one-page PDF.
// Same data as api/payments/receipt.php; staff only. Printing is allowed,
// editing is restricted (owner password stays on the server).
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/receipt.php';
require_once '../../includes/report_export.php';

requireRole(['super-admin', 'secretary']);

$appointmentId = filter_var($_GET['appointment_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$appointmentId) respondError('Receipt not found.', null, 404);
$receipt = loadPaymentReceipt($pdo, (int)$appointmentId);
if (!$receipt) respondError('Receipt not found.', null, 404);

try {
    $bytes = buildReceiptPdf($receipt);
} catch (Throwable $e) {
    error_log('Receipt PDF failed: ' . $e->getMessage());
    respondError('Could not build this receipt.', null, 500);
}
sendExportFile($bytes, 'application/pdf', 'receipt_' . $receipt['receipt']['number'] . '.pdf');
