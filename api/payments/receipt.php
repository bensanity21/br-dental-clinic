<?php
// api/payments/receipt.php - Retrieve a confirmed appointment receipt for staff printing.
// Returns the original flat fields plus `receipt`: itemized lines from the
// visit's invoice when one exists (see includes/receipt.php).
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/receipt.php';

requireRole(['super-admin', 'secretary']);

$appointmentId = filter_var($_GET['appointment_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$appointmentId) respondError('Receipt not found.', null, 404);

$receipt = loadPaymentReceipt($pdo, (int)$appointmentId);
if (!$receipt) respondError('Receipt not found.', null, 404);

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
respondSuccess('Payment receipt retrieved.', $receipt);
