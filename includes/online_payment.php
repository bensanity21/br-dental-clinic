<?php
// includes/online_payment.php - Online payment (PayMongo Checkout) for patients.
//
// Flow: the patient presses "Pay online" -> api/payments/online-start.php works
// out the amount due ON THE SERVER, creates a PayMongo checkout session and
// returns its URL. After paying, PayMongo sends the patient back to the portal,
// which calls api/payments/online-verify.php. That endpoint asks PayMongo
// directly whether the session was paid (the browser is never trusted) and
// records the payment once, in the same tables staff use for counter payments.
//
// Configuration: PAYMONGO_SECRET_KEY (server environment) or
// 'paymongo_secret_key' in config/secrets.local.php. Use a sk_test_ key for
// test mode. Without a key, online payment is reported as not set up.
require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/encrypt.php';
require_once __DIR__ . '/activity.php';

/** Gateway abstraction: the code depends on this, not on PayMongo itself. */
interface PaymentGateway
{
    /**
     * Start a hosted checkout. $order: amount (PHP, 2 decimals), description,
     * reference, success_url, cancel_url. Returns ['id' => ..., 'checkout_url' => ...].
     */
    public function createCheckout(array $order): array;

    /**
     * Look up a checkout. Returns ['paid' => bool, 'amount' => float (PHP),
     * 'payment_id' => string, 'method_type' => string (gcash, paymaya, card, ...)].
     */
    public function fetchCheckout(string $checkoutId): array;
}

final class PayMongoGateway implements PaymentGateway
{
    private const API = 'https://api.paymongo.com/v1/checkout_sessions';

    public function __construct(private string $secretKey) {}

    public function createCheckout(array $order): array
    {
        $centavos = (int)round(((float)$order['amount']) * 100);
        $body = ['data' => ['attributes' => [
            'line_items' => [[
                'currency' => 'PHP',
                'amount' => $centavos,
                'name' => mb_substr((string)$order['description'], 0, 255),
                'quantity' => 1,
            ]],
            'payment_method_types' => ['gcash', 'paymaya', 'card'],
            'description' => mb_substr((string)$order['description'], 0, 255),
            'reference_number' => (string)$order['reference'],
            'success_url' => (string)$order['success_url'],
            'cancel_url' => (string)$order['cancel_url'],
            'show_line_items' => true,
            'send_email_receipt' => false,
        ]]];
        $response = $this->request('POST', self::API, $body);
        $id = (string)($response['data']['id'] ?? '');
        $url = (string)($response['data']['attributes']['checkout_url'] ?? '');
        if ($id === '' || !str_starts_with($url, 'https://')) {
            throw new RuntimeException('PayMongo did not return a checkout session.');
        }
        return ['id' => $id, 'checkout_url' => $url];
    }

    public function fetchCheckout(string $checkoutId): array
    {
        if (!preg_match('/^cs_[A-Za-z0-9]+$/', $checkoutId)) {
            throw new InvalidArgumentException('Invalid checkout session id.');
        }
        $response = $this->request('GET', self::API . '/' . rawurlencode($checkoutId));
        $attributes = $response['data']['attributes'] ?? [];
        foreach (($attributes['payments'] ?? []) as $payment) {
            $p = $payment['attributes'] ?? [];
            if (($p['status'] ?? '') === 'paid') {
                return [
                    'paid' => true,
                    'amount' => round(((int)($p['amount'] ?? 0)) / 100, 2),
                    'payment_id' => (string)($payment['id'] ?? ''),
                    'method_type' => (string)($p['source']['type'] ?? ''),
                ];
            }
        }
        return ['paid' => false, 'amount' => 0.0, 'payment_id' => '', 'method_type' => ''];
    }

    private function request(string $method, string $url, ?array $body = null): array
    {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_HTTPHEADER => [
                'Accept: application/json',
                'Content-Type: application/json',
                'Authorization: Basic ' . base64_encode($this->secretKey . ':'),
            ],
        ]);
        if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
        $raw = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($raw === false) throw new RuntimeException('PayMongo request failed: ' . $error);
        $decoded = json_decode((string)$raw, true);
        if ($status < 200 || $status >= 300 || !is_array($decoded)) {
            $detail = is_array($decoded) ? (string)($decoded['errors'][0]['detail'] ?? '') : '';
            throw new RuntimeException('PayMongo returned HTTP ' . $status . ($detail !== '' ? ': ' . $detail : ''));
        }
        return $decoded;
    }
}

/** The gateway in use; tests pass a replacement. Null when no key is configured. */
function paymentGateway(?PaymentGateway $replacement = null, bool $reset = false): ?PaymentGateway
{
    static $gateway = null;
    static $resolved = false;
    if ($reset) { $gateway = null; $resolved = false; }
    if ($replacement !== null) { $gateway = $replacement; $resolved = true; }
    if (!$resolved) {
        $resolved = true;
        $key = getenv('PAYMONGO_SECRET_KEY');
        if ($key === false || trim($key) === '') {
            $secretsPath = __DIR__ . '/../config/secrets.local.php';
            $secrets = is_file($secretsPath) ? require $secretsPath : [];
            $key = is_array($secrets) ? (string)($secrets['paymongo_secret_key'] ?? '') : '';
        }
        $key = trim((string)$key);
        if (preg_match('/^sk_(test|live)_[A-Za-z0-9]+$/', $key)) $gateway = new PayMongoGateway($key);
    }
    return $gateway;
}

/** PayMongo's smallest checkout amount. */
const ONLINE_PAYMENT_MINIMUM = 20.00;

/**
 * What a patient can pay online for one appointment right now.
 * Returns null when nothing can be paid online, else
 * ['amount' => float, 'target' => 'invoice'|'booking', 'invoice_id' => ?int, 'service_name' => string].
 * Only approved or completed visits: a pending request may still be declined.
 */
function onlinePaymentDue(PDO $pdo, int $appointmentId, int $patientId, bool $lock = false): ?array
{
    $forUpdate = $lock ? ' FOR UPDATE' : '';
    $stmt = $pdo->prepare('SELECT a.id, a.status, s.service_name FROM appointments a LEFT JOIN services s ON s.id = a.service_id
        WHERE a.id = ? AND a.patient_id = ?' . $forUpdate);
    $stmt->execute([$appointmentId, $patientId]);
    $appointment = $stmt->fetch();
    if (!$appointment || !in_array($appointment['status'], ['Approved', 'Completed'], true)) return null;
    $serviceName = (string)($appointment['service_name'] ?? 'Dental visit');

    $invoice = $pdo->prepare('SELECT id, base_amount, discount_amount, status, service_name FROM clinic_transactions WHERE appointment_id = ?' . $forUpdate);
    $invoice->execute([$appointmentId]);
    $tx = $invoice->fetch();
    if ($tx) {
        if (!in_array($tx['status'], ['Open', 'Partially paid'], true)) return null;
        $total = invoiceTotal($pdo, (int)$tx['id'], (float)$tx['base_amount'], (float)$tx['discount_amount']);
        $balance = round($total - invoicePaid($pdo, (int)$tx['id']), 2);
        return $balance >= ONLINE_PAYMENT_MINIMUM
            ? ['amount' => $balance, 'target' => 'invoice', 'invoice_id' => (int)$tx['id'], 'service_name' => (string)$tx['service_name']]
            : null;
    }
    if ($appointment['status'] !== 'Approved') return null;
    $booking = $pdo->prepare("SELECT amount FROM payment_transactions WHERE appointment_id = ? AND status = 'Pending'" . $forUpdate);
    $booking->execute([$appointmentId]);
    $amount = $booking->fetchColumn();
    if ($amount === false || (float)$amount < ONLINE_PAYMENT_MINIMUM) return null;
    return ['amount' => round((float)$amount, 2), 'target' => 'booking', 'invoice_id' => null, 'service_name' => $serviceName];
}

function invoiceTotal(PDO $pdo, int $invoiceId, float $base, float $discount): float
{
    $addons = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_addons WHERE transaction_id = ?');
    $addons->execute([$invoiceId]);
    return round($base + (float)$addons->fetchColumn() - $discount, 2);
}

function invoicePaid(PDO $pdo, int $invoiceId): float
{
    $paid = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_payments WHERE transaction_id = ?');
    $paid->execute([$invoiceId]);
    return round((float)$paid->fetchColumn(), 2);
}

/**
 * Keep the appointment's booking payment in step with its invoice: once the
 * invoice is fully paid, the booking payment shows as Paid too, so patients
 * see "Paid" and staff can print the receipt. Call inside a DB transaction.
 */
function syncBookingPaymentWithInvoice(PDO $pdo, int $appointmentId, ?int $staffId): void
{
    $stmt = $pdo->prepare("SELECT status FROM clinic_transactions WHERE appointment_id = ?");
    $stmt->execute([$appointmentId]);
    if ($stmt->fetchColumn() !== 'Paid') return;
    // The ledger already holds the money; this only flips the booking claim,
    // so staff cannot confirm the same amount again with Confirm receipt.
    $pdo->prepare("UPDATE payment_transactions SET status = 'Paid', paid_at = COALESCE(paid_at, NOW()), verified_by = COALESCE(verified_by, ?)
        WHERE appointment_id = ? AND status = 'Pending'")->execute([$staffId, $appointmentId]);
}

/** PayMongo source type -> the clinic's payment method names. */
function onlinePaymentMethod(string $type): string
{
    return in_array($type, ['card'], true) ? 'Card' : 'E-Wallet';
}

/**
 * Record a confirmed online payment once. $row is the locked online_payments row.
 * Returns the resulting status label for the patient.
 */
function recordOnlinePayment(PDO $pdo, array $row, array $checkout): string
{
    $appointmentId = (int)$row['appointment_id'];
    $method = onlinePaymentMethod((string)$checkout['method_type']);
    $reference = 'PayMongo ' . ($checkout['payment_id'] ?: $row['checkout_id'])
        . ($checkout['method_type'] !== '' ? ' (' . $checkout['method_type'] . ')' : '');
    $amount = round((float)$checkout['amount'], 2);

    $invoice = $pdo->prepare('SELECT id, base_amount, discount_amount, status FROM clinic_transactions WHERE appointment_id = ? FOR UPDATE');
    $invoice->execute([$appointmentId]);
    $tx = $invoice->fetch();
    if ($tx && $tx['status'] !== 'Cancelled') {
        $total = invoiceTotal($pdo, (int)$tx['id'], (float)$tx['base_amount'], (float)$tx['discount_amount']);
        $pdo->prepare('INSERT INTO clinic_transaction_payments (transaction_id, amount, method, reference_details, paid_at, recorded_by) VALUES (?, ?, ?, ?, NOW(), NULL)')
            ->execute([(int)$tx['id'], $amount, $method, encryptData($reference)]);
        $paid = invoicePaid($pdo, (int)$tx['id']);
        $state = $paid + 0.0001 >= $total ? 'Paid' : 'Partially paid';
        $pdo->prepare('UPDATE clinic_transactions SET status = ? WHERE id = ?')->execute([$state, (int)$tx['id']]);
        syncBookingPaymentWithInvoice($pdo, $appointmentId, null);
    } else {
        // Paid before the visit: the booking payment becomes Paid. Completing the
        // visit later copies it into the invoice ledger (api/appointments/status.php).
        $pdo->prepare("UPDATE payment_transactions SET status = 'Paid', method = ?, amount = ?, paid_at = NOW(), verified_by = NULL
            WHERE appointment_id = ? AND status = 'Pending'")->execute([$method, $amount, $appointmentId]);
        $state = 'Paid';
    }
    $pdo->prepare("UPDATE online_payments SET status = 'Paid', payment_reference = ?, method = ?, paid_at = NOW() WHERE id = ?")
        ->execute([(string)$checkout['payment_id'], $method, (int)$row['id']]);
    logActivity($pdo, 'payment.online', 'appointments', $appointmentId, 'Online payment received through PayMongo.', [
        'amount' => $amount, 'method' => $method,
    ]);
    return $state;
}
