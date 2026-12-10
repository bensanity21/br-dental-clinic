<?php
// includes/receipt.php - one payment receipt, as the screen, print and PDF versions show it.
//
// Source: the confirmed appointment payment (payment_transactions, status Paid).
// When the visit also has an invoice (clinic_transactions) its stored lines are
// itemized: the service, each add-on, the discount, every recorded payment and
// the balance. Totals use the same formula as the Transactions page; nothing is
// recalculated differently. The system stores no quantity, so each stored line
// counts once (Qty 1), and no cash tendered, so a balance is shown, not change.
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/phone.php';

function loadPaymentReceipt(PDO $pdo, int $appointmentId): ?array
{
    $stmt = $pdo->prepare("SELECT pt.id AS payment_id, pt.amount, pt.currency, pt.method, pt.paid_at,
            a.id AS appointment_id, a.appointment_date, a.time_slot,
            u.full_name AS patient_name, u.patient_code, u.email AS patient_email, u.phone_number AS patient_phone,
            s.service_name, d.full_name AS dentist_name,
            verifier.full_name AS verified_by,
            c.clinic_name, c.phone_number AS clinic_phone, c.address AS clinic_address
        FROM payment_transactions pt
        JOIN appointments a ON a.id = pt.appointment_id
        LEFT JOIN users u ON u.id = a.patient_id
        LEFT JOIN services s ON s.id = a.service_id
        LEFT JOIN dentists d ON d.id = a.dentist_id
        LEFT JOIN users verifier ON verifier.id = pt.verified_by
        LEFT JOIN clinic_settings c ON c.id = 1
        WHERE a.id = ? AND pt.status = 'Paid'
        LIMIT 1");
    $stmt->execute([$appointmentId]);
    $row = $stmt->fetch();
    if (!$row) return null;

    $currency = (string)($row['currency'] ?: 'PHP');
    $items = [];
    $discount = 0.0;
    $discountReason = '';
    $paid = (float)$row['amount'];
    $methods = [(string)$row['method']];
    $receivedBy = (string)($row['verified_by'] ?? '');
    $status = 'Paid';
    $invoiceId = null;

    $invoice = $pdo->prepare('SELECT id, service_name, currency, base_amount, discount_amount, discount_reason, status FROM clinic_transactions WHERE appointment_id = ? LIMIT 1');
    $invoice->execute([$appointmentId]);
    $tx = $invoice->fetch();
    if ($tx) {
        $invoiceId = (int)$tx['id'];
        $currency = (string)($tx['currency'] ?: $currency);
        $items[] = ['description' => (string)$tx['service_name'], 'qty' => 1, 'price' => (float)$tx['base_amount'], 'amount' => (float)$tx['base_amount']];
        $addons = $pdo->prepare('SELECT name_snapshot, amount FROM clinic_transaction_addons WHERE transaction_id = ? ORDER BY id');
        $addons->execute([$invoiceId]);
        foreach ($addons->fetchAll() as $addon) {
            $items[] = ['description' => (string)$addon['name_snapshot'], 'qty' => 1, 'price' => (float)$addon['amount'], 'amount' => (float)$addon['amount']];
        }
        $discount = (float)$tx['discount_amount'];
        $discountReason = (string)($tx['discount_reason'] ?? '');
        $payments = $pdo->prepare('SELECT p.amount, p.method, u.full_name AS recorded_by FROM clinic_transaction_payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.transaction_id = ? ORDER BY p.paid_at, p.id');
        $payments->execute([$invoiceId]);
        $ledger = $payments->fetchAll();
        if ($ledger) {
            $paid = 0.0;
            $methods = [];
            foreach ($ledger as $payment) {
                $paid += (float)$payment['amount'];
                $methods[] = (string)$payment['method'];
            }
            if ($receivedBy === '') $receivedBy = (string)(end($ledger)['recorded_by'] ?? '');
        }
        $status = (string)$tx['status'];
    } else {
        $items[] = ['description' => (string)($row['service_name'] ?: 'Dental service'), 'qty' => 1, 'price' => (float)$row['amount'], 'amount' => (float)$row['amount']];
    }

    $subtotal = round(array_sum(array_column($items, 'amount')), 2);
    // Same formula as api/transactions/list.php.
    $total = $tx ? max(0, round($subtotal - $discount, 2)) : $subtotal;
    $balance = max(0, round($total - $paid, 2));

    $row['patient_phone'] = phoneForDisplay($row['patient_phone']);
    $row['receipt'] = [
        'title' => 'Payment Receipt',
        'number' => 'BR-' . (int)$row['payment_id'],
        'issued_at' => (string)$row['paid_at'],
        'status' => $status,
        'currency' => $currency,
        'clinic' => [
            'name' => (string)($row['clinic_name'] ?: CLINIC_NAME),
            'address' => (string)($row['clinic_address'] ?: CLINIC_ADDRESS),
            'phone' => (string)($row['clinic_phone'] ?: CLINIC_PHONE),
        ],
        'patient' => [
            'name' => (string)($row['patient_name'] ?? ''),
            'code' => (string)($row['patient_code'] ?? ''),
            'phone' => (string)($row['patient_phone'] ?? ''),
            'email' => (string)($row['patient_email'] ?? ''),
        ],
        'visit' => [
            'appointment_id' => (int)$row['appointment_id'],
            'date' => (string)$row['appointment_date'],
            'time' => (string)$row['time_slot'],
            'dentist' => (string)($row['dentist_name'] ?? ''),
        ],
        'items' => $items,
        'subtotal' => $subtotal,
        'discount' => round($discount, 2),
        'discount_reason' => $discountReason,
        'total' => $total,
        'amount_paid' => round($paid, 2),
        'balance' => $balance,
        'methods' => array_values(array_unique(array_filter($methods))),
        'received_by' => $receivedBy,
        'invoice_id' => $invoiceId,
    ];
    return $row;
}

function receiptMoney(float $amount, string $currency = 'PHP'): string
{
    return ($currency === 'PHP' ? 'PHP ' : $currency . ' ') . number_format($amount, 2);
}

/** Receipt as a one-page A4 PDF (restricted: print allowed, no editing). */
function buildReceiptPdf(array $receiptRow): string
{
    require_once __DIR__ . '/pdf_document.php';
    $r = $receiptRow['receipt'];
    $pdf = new PdfDocument(['Title' => $r['title'] . ' ' . $r['number'], 'Author' => $r['clinic']['name'], 'Subject' => $r['patient']['name']]);
    $pdf->restrict(exportProtectionPassword());
    $hasLogo = $pdf->useJpeg(dirname(__DIR__) . '/brand-icon.png');
    $pdf->addPage();
    $left = 50.0;
    $right = PdfDocument::W - 50.0;
    $width = $right - $left;
    $ink = [31, 42, 48];
    $muted = [85, 99, 106];
    $teal = [20, 120, 102];
    $money = static fn(float $v): string => receiptMoney($v, $r['currency']);

    // Header: logo, clinic, contact | title, number
    $y = 48.0;
    $textLeft = $left;
    if ($hasLogo) { $pdf->drawImage($left, $y, 52, 52); $textLeft = $left + 64; }
    $pdf->text($textLeft, $y + 18, $r['clinic']['name'], 17, true, $teal);
    $addressLines = PdfDocument::wrap($r['clinic']['address'], 250, 9);
    $ay = $y + 33;
    foreach ($addressLines as $line) { $pdf->text($textLeft, $ay, $line, 9, false, $muted); $ay += 11.5; }
    if ($r['clinic']['phone'] !== '') $pdf->text($textLeft, $ay, 'Tel: ' . $r['clinic']['phone'], 9, false, $muted);
    $pdf->text($right, $y + 18, strtoupper($r['title']), 15, true, $ink, 'right');
    $pdf->text($right, $y + 35, 'Receipt No. ' . $r['number'], 10, true, $ink, 'right');
    $pdf->text($right, $y + 49, 'Issued ' . $r['issued_at'], 9, false, $muted, 'right');
    // Status badge (outlined so it reads in black and white)
    $badge = strtoupper($r['status']);
    $bw = PdfDocument::width($badge, 8.5, true) + 16;
    $pdf->rect($right - $bw, $y + 56, $bw, 16, $r['status'] === 'Paid' ? [229, 243, 238] : [253, 243, 224], $r['status'] === 'Paid' ? $teal : [161, 98, 7], 8);
    $pdf->text($right - $bw / 2, $y + 67.5, $badge, 8.5, true, $r['status'] === 'Paid' ? [15, 95, 81] : [133, 77, 14], 'center');
    $y = max($ay, $y + 72) + 22;
    $pdf->line($left, $y, $right, $y, $teal, 1.4);
    $y += 22;

    // Patient and visit details
    $col2 = $left + $width / 2 + 10;
    $pdf->text($left, $y, 'BILLED TO', 8.5, true, $muted);
    $pdf->text($col2, $y, 'VISIT', 8.5, true, $muted);
    $y += 15;
    $leftLines = array_values(array_filter([
        [$r['patient']['name'], true],
        $r['patient']['code'] !== '' ? ['Patient ID: ' . $r['patient']['code'], false] : null,
        $r['patient']['phone'] !== '' ? [$r['patient']['phone'], false] : null,
        $r['patient']['email'] !== '' ? [$r['patient']['email'], false] : null,
    ]));
    $rightLines = array_values(array_filter([
        [trim($r['visit']['date'] . '  ' . $r['visit']['time']), true],
        $r['visit']['dentist'] !== '' ? ['Dentist: ' . $r['visit']['dentist'], false] : null,
        ['Appointment #' . $r['visit']['appointment_id'], false],
    ]));
    $rows = max(count($leftLines), count($rightLines));
    for ($i = 0; $i < $rows; $i++) {
        if (isset($leftLines[$i])) $pdf->text($left, $y, PdfDocument::fit($leftLines[$i][0], $width / 2 - 14, 10, $leftLines[$i][1]), 10, $leftLines[$i][1], $ink);
        if (isset($rightLines[$i])) $pdf->text($col2, $y, PdfDocument::fit($rightLines[$i][0], $right - $col2, 10, $rightLines[$i][1]), 10, $rightLines[$i][1], $ink);
        $y += 14;
    }
    $y += 16;

    // Items table
    $cQty = $right - 210;
    $cPrice = $right - 100;
    $pdf->rect($left, $y, $width, 22, [234, 241, 239], [190, 205, 200]);
    $pdf->text($left + 8, $y + 14.5, 'Service / item', 9, true, $ink);
    $pdf->text($cQty, $y + 14.5, 'Qty', 9, true, $ink, 'right');
    $pdf->text($cPrice, $y + 14.5, 'Price', 9, true, $ink, 'right');
    $pdf->text($right - 8, $y + 14.5, 'Amount', 9, true, $ink, 'right');
    $y += 22;
    foreach ($r['items'] as $item) {
        $lines = PdfDocument::wrap($item['description'], $cQty - $left - 40, 10);
        $height = max(24, count($lines) * 12 + 12);
        foreach ($lines as $n => $line) $pdf->text($left + 8, $y + 15 + $n * 12, $line, 10, false, $ink);
        $pdf->text($cQty, $y + 15, (string)$item['qty'], 10, false, $ink, 'right');
        $pdf->text($cPrice, $y + 15, $money((float)$item['price']), 10, false, $ink, 'right');
        $pdf->text($right - 8, $y + 15, $money((float)$item['amount']), 10, false, $ink, 'right');
        $y += $height;
        $pdf->line($left, $y, $right, $y);
    }
    $y += 14;

    // Totals
    $labelX = $right - 200;
    $totalLine = static function (string $label, string $value, bool $strong = false) use ($pdf, &$y, $labelX, $right, $ink, $muted): void {
        $pdf->text($labelX, $y, $label, $strong ? 11 : 10, $strong, $strong ? $ink : $muted);
        $pdf->text($right - 8, $y, $value, $strong ? 11 : 10, $strong, $ink, 'right');
        $y += $strong ? 20 : 16;
    };
    $totalLine('Subtotal', $money($r['subtotal']));
    if ($r['invoice_id']) $totalLine('Discount' . ($r['discount_reason'] !== '' ? ' (' . PdfDocument::fit($r['discount_reason'], 80, 10) . ')' : ''), '- ' . $money($r['discount']));
    $pdf->line($labelX, $y - 10, $right, $y - 10, [150, 165, 160]);
    $y += 4;
    $totalLine('Total', $money($r['total']), true);
    $totalLine('Amount paid', $money($r['amount_paid']));
    $totalLine('Balance', $money($r['balance']), true);
    $totalLine('Payment method', implode(', ', $r['methods']) ?: '-');

    // Footer: received by + thank you
    $y = max($y + 40, 640);
    $pdf->line($left, $y, $left + 200, $y, [120, 130, 135]);
    $pdf->text($left, $y + 14, 'Received by', 8.5, true, $muted);
    if ($r['received_by'] !== '') $pdf->text($left, $y - 6, $r['received_by'], 10, false, $ink);
    $pdf->text($right, $y + 14, 'Thank you for trusting ' . $r['clinic']['name'] . '!', 10, true, $teal, 'right');
    $pdf->text($right, $y + 28, 'Please keep this receipt for your records.', 8.5, false, $muted, 'right');
    return $pdf->output();
}
