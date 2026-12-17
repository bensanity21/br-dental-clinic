<?php
// api/payments/online-start.php - Patient starts an online payment (PayMongo Checkout).
// The amount is worked out here from the database, never taken from the browser.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/online_payment.php';

requireLogin();
requireRole(['patient']);
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') respondError('Method not allowed.', null, 405);

$data = json_decode(file_get_contents('php://input'), true);
$appointmentId = filter_var($data['appointment_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$appointmentId) respondError('A valid appointment is required.', null, 400);
$patientId = (int)currentUser()['id'];

$gateway = paymentGateway();
if (!$gateway) respondError('Online payment is not available yet. Please pay at the clinic.', null, 503);
if (APP_BASE_URL === '') respondError('Online payment is not available right now. Please pay at the clinic.', null, 503);

try {
    $due = onlinePaymentDue($pdo, (int)$appointmentId, $patientId);
    if (!$due) respondError('There is nothing to pay online for this appointment.', null, 409);

    // One open checkout per appointment: reuse it if it is still for the same amount.
    $open = $pdo->prepare("SELECT id, checkout_id, amount FROM online_payments WHERE appointment_id = ? AND status = 'Pending' ORDER BY id DESC LIMIT 1");
    $open->execute([$appointmentId]);
    $existing = $open->fetch();
    if ($existing) {
        $check = $gateway->fetchCheckout((string)$existing['checkout_id']);
        if ($check['paid']) {
            respondError('This payment was already made. Refresh the page to see it.', ['online_payment_id' => (int)$existing['id']], 409);
        }
        $pdo->prepare("UPDATE online_payments SET status = 'Expired' WHERE id = ? AND status = 'Pending'")->execute([(int)$existing['id']]);
    }

    $pdo->prepare('INSERT INTO online_payments (appointment_id, patient_id, checkout_id, amount) VALUES (?, ?, ?, ?)')
        ->execute([$appointmentId, $patientId, 'pending-' . bin2hex(random_bytes(8)), $due['amount']]);
    $rowId = (int)$pdo->lastInsertId();

    $back = APP_BASE_URL . '/patient?view=appointments&online_payment=' . $rowId;
    $checkout = $gateway->createCheckout([
        'amount' => $due['amount'],
        'description' => CLINIC_NAME . ' - ' . $due['service_name'] . ' (appointment #' . $appointmentId . ')',
        'reference' => 'BRDC-' . $appointmentId . '-' . $rowId,
        'success_url' => $back,
        'cancel_url' => $back . '&cancelled=1',
    ]);
    $pdo->prepare('UPDATE online_payments SET checkout_id = ? WHERE id = ?')->execute([$checkout['id'], $rowId]);
    logActivity($pdo, 'payment.online.start', 'appointments', (int)$appointmentId, 'Patient started an online payment.', ['amount' => $due['amount']]);
    respondSuccess('Checkout created.', ['checkout_url' => $checkout['checkout_url'], 'amount' => $due['amount'], 'online_payment_id' => $rowId]);
} catch (Throwable $e) {
    if (isset($rowId)) $pdo->prepare("UPDATE online_payments SET status = 'Expired' WHERE id = ?")->execute([$rowId]);
    error_log('Online payment start failed: ' . $e->getMessage());
    respondError('Could not start the online payment. Please try again or pay at the clinic.', null, 502);
}
