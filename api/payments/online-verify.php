<?php
// api/payments/online-verify.php - After returning from PayMongo, confirm the payment.
// PayMongo is asked directly whether the checkout was paid; the result is recorded once.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/online_payment.php';

requireLogin();
requireRole(['patient']);
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') respondError('Method not allowed.', null, 405);

$data = json_decode(file_get_contents('php://input'), true);
$rowId = filter_var($data['online_payment_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$rowId) respondError('Payment not found.', null, 404);
$patientId = (int)currentUser()['id'];
$gateway = paymentGateway();
if (!$gateway) respondError('Online payment is not available yet.', null, 503);

try {
    $stmt = $pdo->prepare('SELECT id, appointment_id, checkout_id, amount, status FROM online_payments WHERE id = ? AND patient_id = ?');
    $stmt->execute([$rowId, $patientId]);
    $row = $stmt->fetch();
    if (!$row) respondError('Payment not found.', null, 404);
    if ($row['status'] === 'Paid') respondSuccess('Payment received.', ['status' => 'Paid', 'amount' => (float)$row['amount']]);
    if (!str_starts_with((string)$row['checkout_id'], 'cs_')) respondError('Payment not found.', null, 404);

    // Ask PayMongo outside the DB transaction (network call), then record under a lock.
    $checkout = $gateway->fetchCheckout((string)$row['checkout_id']);
    if (!$checkout['paid']) respondSuccess('Payment not completed.', ['status' => 'Unpaid']);

    $pdo->beginTransaction();
    $lock = $pdo->prepare('SELECT id, appointment_id, checkout_id, amount, status FROM online_payments WHERE id = ? FOR UPDATE');
    $lock->execute([$rowId]);
    $locked = $lock->fetch();
    if ($locked['status'] === 'Paid') {
        $pdo->commit();
        respondSuccess('Payment received.', ['status' => 'Paid', 'amount' => (float)$locked['amount']]);
    }
    $state = recordOnlinePayment($pdo, $locked, $checkout);
    $pdo->commit();
    respondSuccess('Payment received. Thank you!', ['status' => 'Paid', 'invoice_status' => $state, 'amount' => (float)$checkout['amount']]);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Online payment verify failed: ' . $e->getMessage());
    respondError('Could not confirm the payment yet. Please refresh in a moment.', null, 502);
}
