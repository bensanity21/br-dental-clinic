<?php
// Update one transaction's add-ons/discount or record a partial/full payment.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/activity.php';
require_once '../../includes/online_payment.php';

requireRole(['super-admin', 'secretary']);
$user = currentUser();
$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Invalid request body.', null, 400);
$transactionId = filter_var($data['transaction_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$action = $data['action'] ?? '';
if (!$transactionId || !in_array($action, ['update', 'payment'], true)) respondError('A valid transaction and action are required.', null, 400);

$pdo->beginTransaction();
try {
    $stmt = $pdo->prepare('SELECT id, appointment_id, service_id, base_amount, discount_amount, status FROM clinic_transactions WHERE id = ? FOR UPDATE');
    $stmt->execute([$transactionId]);
    $transaction = $stmt->fetch();
    if (!$transaction) { $pdo->rollBack(); respondError('Transaction not found.', null, 404); }
    if ($transaction['status'] === 'Cancelled') { $pdo->rollBack(); respondError('Cancelled transactions cannot be changed.', null, 409); }
    if ($action === 'update') {
        $addonIds = $data['addon_ids'] ?? [];
        if (!is_array($addonIds) || count($addonIds) > 20) { $pdo->rollBack(); respondError('Choose no more than 20 add-ons.', null, 422); }
        $addonIds = array_values(array_unique(array_filter(array_map(static fn($id) => filter_var($id, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]), $addonIds))));
        $addons = [];
        $retainedStmt = $pdo->prepare('SELECT ca.addon_id AS id, ca.name_snapshot AS name, ca.amount
            FROM clinic_transaction_addons ca LEFT JOIN service_addons sa ON sa.id = ca.addon_id
            WHERE ca.transaction_id = ? AND (ca.addon_id IS NULL OR sa.is_active = 0)');
        $retainedStmt->execute([$transactionId]);
        $retainedAddons = $retainedStmt->fetchAll();
        if ($addonIds) {
            $marks = implode(',', array_fill(0, count($addonIds), '?'));
            $addonStmt = $pdo->prepare("SELECT id, name, amount FROM service_addons WHERE is_active = 1 AND (service_id IS NULL OR service_id = ?) AND id IN ($marks)");
            $addonStmt->execute(array_merge([(int)$transaction['service_id']], $addonIds));
            $addons = $addonStmt->fetchAll();
            if (count($addons) !== count($addonIds)) { $pdo->rollBack(); respondError('One or more selected add-ons are no longer available for this service.', null, 409); }
        }
        // Preserve historical snapshots for removed or deactivated catalog
        // entries when staff edit a discount or other current charges.
        $addons = array_merge($addons, $retainedAddons);
        $addonTotal = array_sum(array_map(static fn($item) => (float)$item['amount'], $addons));
        $subtotal = round((float)$transaction['base_amount'] + $addonTotal, 2);
        $discountRaw = $data['discount_amount'] ?? 0;
        if (!is_numeric($discountRaw) || !is_finite((float)$discountRaw)) { $pdo->rollBack(); respondError('Enter a valid discount amount.', null, 422); }
        $discount = round((float)$discountRaw, 2);
        $reason = trim((string)($data['discount_reason'] ?? ''));
        if ($discount < 0 || $discount > $subtotal || ($discount > 0 && (strlen($reason) < 3 || strlen($reason) > 255))) {
            $pdo->rollBack(); respondError('Discount must be between zero and the subtotal; include a reason for any discount.', null, 422);
        }
        $paidStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_payments WHERE transaction_id = ?');
        $paidStmt->execute([$transactionId]);
        $paid = (float)$paidStmt->fetchColumn();
        if ($subtotal - $discount + 0.0001 < $paid) { $pdo->rollBack(); respondError('The new total cannot be less than payments already recorded.', null, 409); }
        $pdo->prepare('UPDATE clinic_transactions SET discount_amount = ?, discount_reason = ?, updated_by = ? WHERE id = ?')
            ->execute([$discount, $discount > 0 ? $reason : null, (int)$user['id'], $transactionId]);
        $pdo->prepare('DELETE FROM clinic_transaction_addons WHERE transaction_id = ?')->execute([$transactionId]);
        $insertAddon = $pdo->prepare('INSERT INTO clinic_transaction_addons (transaction_id, addon_id, name_snapshot, amount) VALUES (?, ?, ?, ?)');
        foreach ($addons as $addon) $insertAddon->execute([$transactionId, $addon['id'], $addon['name'], $addon['amount']]);
        $total = round($subtotal - $discount, 2);
        $status = $paid <= 0 ? 'Open' : ($paid + 0.0001 >= $total ? 'Paid' : 'Partially paid');
        $pdo->prepare('UPDATE clinic_transactions SET status = ?, updated_by = ? WHERE id = ?')->execute([$status, (int)$user['id'], $transactionId]);
        syncBookingPaymentWithInvoice($pdo, (int)$transaction['appointment_id'], (int)$user['id']);
        logActivity($pdo, 'transaction.update', 'clinic_transactions', (int)$transactionId, 'Transaction charges updated.', [
            'addon_count' => count($addons), 'discount_amount' => $discount, 'discount_reason' => $discount > 0 ? $reason : null,
        ]);
        $pdo->commit();
        respondSuccess('Transaction updated.', ['id' => (int)$transactionId, 'status' => $status, 'total_amount' => $total]);
    }

    if (!in_array($transaction['status'], ['Open', 'Partially paid'], true)) { $pdo->rollBack(); respondError('Only open balances can receive payments.', null, 409); }
    $method = $data['method'] ?? '';
    if (!is_string($method) || !in_array($method, ['Cash', 'Card', 'E-Wallet', 'Bank Transfer'], true)) { $pdo->rollBack(); respondError('Choose a supported payment method.', null, 422); }
    $amountRaw = $data['amount'] ?? null;
    if (!is_numeric($amountRaw) || !is_finite((float)$amountRaw)) { $pdo->rollBack(); respondError('Enter a valid payment amount.', null, 422); }
    $amount = round((float)$amountRaw, 2);
    $addonsStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_addons WHERE transaction_id = ?');
    $addonsStmt->execute([$transactionId]);
    $paidStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_payments WHERE transaction_id = ?');
    $paidStmt->execute([$transactionId]);
    $paid = (float)$paidStmt->fetchColumn();
    $total = round((float)$transaction['base_amount'] + (float)$addonsStmt->fetchColumn() - (float)$transaction['discount_amount'], 2);
    $balance = max(0, round($total - $paid, 2));
    if ($amount <= 0 || $amount > $balance) { $pdo->rollBack(); respondError('Payment must be greater than zero and no more than the remaining balance.', null, 422); }
    $reference = trim((string)($data['reference_details'] ?? ''));
    if (in_array($method, ['Card', 'E-Wallet', 'Bank Transfer'], true) && (strlen($reference) < 3 || strlen($reference) > 255)) {
        $pdo->rollBack(); respondError('Enter a valid payment reference for this method.', null, 422);
    }
    if (strlen($reference) > 255) { $pdo->rollBack(); respondError('Payment reference is too long.', null, 422); }
    $paidAtRaw = trim((string)($data['paid_at'] ?? ''));
    $paidAt = null;
    if ($paidAtRaw !== '') {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d\\TH:i', $paidAtRaw);
        if (!$date || $date->format('Y-m-d\\TH:i') !== $paidAtRaw || $date > new DateTimeImmutable()) { $pdo->rollBack(); respondError('Enter a valid payment date and time that is not in the future.', null, 422); }
        $paidAt = $date->format('Y-m-d H:i:s');
    }
    $referenceCipher = $reference !== '' ? encryptData($reference) : null;
    $pdo->prepare('INSERT INTO clinic_transaction_payments (transaction_id, amount, method, reference_details, paid_at, recorded_by) VALUES (?, ?, ?, ?, COALESCE(?, NOW()), ?)')
        ->execute([$transactionId, $amount, $method, $referenceCipher, $paidAt, (int)$user['id']]);
    $newPaid = round($paid + $amount, 2);
    $status = $newPaid + 0.0001 >= $total ? 'Paid' : 'Partially paid';
    $pdo->prepare('UPDATE clinic_transactions SET status = ?, updated_by = ? WHERE id = ?')->execute([$status, (int)$user['id'], $transactionId]);
    // A fully paid invoice also marks the appointment's payment Paid, so the
    // patient sees it as paid and staff can print the receipt.
    syncBookingPaymentWithInvoice($pdo, (int)$transaction['appointment_id'], (int)$user['id']);
    logActivity($pdo, 'transaction.payment', 'clinic_transactions', (int)$transactionId, 'Payment recorded.', ['amount' => $amount, 'method' => $method]);
    $pdo->commit();
    respondSuccess('Payment recorded.', ['id' => (int)$transactionId, 'status' => $status, 'amount_paid' => $newPaid, 'balance_due' => max(0, round($total - $newPaid, 2))]);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Transaction update failed: ' . $e->getMessage());
    respondError('Could not update the transaction. Please try again.', null, 500);
}
