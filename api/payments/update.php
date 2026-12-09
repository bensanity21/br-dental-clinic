<?php
// api/payments/update.php - Mark the appointment's initial payment as received (staff only).
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin', 'secretary']);

$data = json_decode(file_get_contents('php://input'), true);
$appointmentId = $data['appointment_id'] ?? null;
if ((!is_int($appointmentId) && !(is_string($appointmentId) && ctype_digit($appointmentId))) || (int)$appointmentId < 1) {
    respondError('A valid appointment is required.', null, 400);
}
$appointmentId = (int)$appointmentId;
$adminId = (int)(currentUser()['id'] ?? 0);

try {
    $pdo->beginTransaction();
    $appointment = $pdo->prepare('SELECT id, status FROM appointments WHERE id = ? FOR UPDATE');
    $appointment->execute([$appointmentId]);
    $row = $appointment->fetch();
    if (!$row) {
        $pdo->rollBack();
        respondError('Appointment not found.', null, 404);
    }
    if ($row['status'] === 'Cancelled') {
        $pdo->rollBack();
        respondError('A cancelled appointment cannot be marked as paid.', null, 409);
    }
    $payment = $pdo->prepare("SELECT id, status FROM payment_transactions WHERE appointment_id = ? FOR UPDATE");
    $payment->execute([$appointmentId]);
    $transaction = $payment->fetch();
    if (!$transaction) {
        $pdo->rollBack();
        respondError('Payment record not found.', null, 404);
    }
    if ($transaction['status'] === 'Cancelled') {
        $pdo->rollBack();
        respondError('This payment was cancelled and cannot be marked as paid.', null, 409);
    }
    if ($transaction['status'] !== 'Paid') {
        $pdo->prepare("UPDATE payment_transactions SET status = 'Paid', paid_at = NOW(), verified_by = ? WHERE id = ? AND status = 'Pending'")
            ->execute([$adminId, (int)$transaction['id']]);
        logActivity($pdo, 'payment.mark_paid', 'payment_transactions', (int)$transaction['id'],
            'Payment for appointment #' . $appointmentId . ' was marked received.');
    }
    $invoiceStmt = $pdo->prepare('SELECT id, base_amount, discount_amount, status FROM clinic_transactions WHERE appointment_id = ? FOR UPDATE');
    $invoiceStmt->execute([$appointmentId]);
    $invoice = $invoiceStmt->fetch();
    if ($invoice && $transaction['status'] !== 'Paid') {
        $paymentDetails = $pdo->prepare('SELECT id, amount, method, paid_at, verified_by FROM payment_transactions WHERE id = ?');
        $paymentDetails->execute([(int)$transaction['id']]);
        $details = $paymentDetails->fetch();
        if ($details) {
            $method = $details['method'] === 'E-Cash' ? 'E-Wallet' : $details['method'];
            if (!in_array($method, ['Cash', 'Card', 'E-Wallet', 'Bank Transfer'], true)) $method = 'Cash';
            $pdo->prepare('INSERT IGNORE INTO clinic_transaction_payments (transaction_id, source_payment_id, amount, method, paid_at, recorded_by) VALUES (?, ?, ?, ?, COALESCE(?, NOW()), ?)')
                ->execute([(int)$invoice['id'], (int)$details['id'], $details['amount'], $method, $details['paid_at'], $details['verified_by']]);
            $paidStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_payments WHERE transaction_id = ?');
            $paidStmt->execute([(int)$invoice['id']]);
            $paid = (float)$paidStmt->fetchColumn();
            $addonsStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_addons WHERE transaction_id = ?');
            $addonsStmt->execute([(int)$invoice['id']]);
            $total = (float)$invoice['base_amount'] + (float)$addonsStmt->fetchColumn() - (float)$invoice['discount_amount'];
            $state = $paid + 0.0001 >= $total ? 'Paid' : 'Partially paid';
            $pdo->prepare('UPDATE clinic_transactions SET status = ?, updated_by = ? WHERE id = ?')
                ->execute([$state, $adminId, (int)$invoice['id']]);
        }
    }
    $pdo->commit();
    respondSuccess('Payment marked as received.', ['appointment_id' => $appointmentId, 'status' => 'Paid']);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Payment update failed: ' . $e->getMessage());
    respondError('Could not update the payment. Please try again.', null, 500);
}
