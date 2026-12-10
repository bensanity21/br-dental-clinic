<?php
// includes/report_export.php - shared setup for the protected report downloads.
//
// Both downloads (Excel and PDF) read the same filters and build the same
// report rows as the on-screen report, across every row (no paging), and add
// the clinic name, report title, date range, date generated and who made it.
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/response.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/reports.php';
require_once __DIR__ . '/pdf_document.php';

/**
 * Validate the request, build the report and collect the header details.
 *
 * @return array{report:array,from:string,to:string,clinic:array,meta:array,rows:array[],total:?array,slug:string}
 */
function reportExportContext(PDO $pdo): array
{
    requireLogin();
    requireRole(['super-admin', 'secretary']);

    $from = $_GET['from'] ?? date('Y-m-01');
    $to = $_GET['to'] ?? date('Y-m-d');
    $type = $_GET['type'] ?? 'appointments';
    if (!is_string($from) || !is_string($to) || !is_string($type)) {
        respondError('Report filters must be text values.', null, 400);
    }
    $fromDate = DateTime::createFromFormat('!Y-m-d', $from);
    $toDate = DateTime::createFromFormat('!Y-m-d', $to);
    if (!$fromDate || $fromDate->format('Y-m-d') !== $from || !$toDate || $toDate->format('Y-m-d') !== $to) {
        respondError('Enter the date range as YYYY-MM-DD.', null, 400);
    }
    if ($from > $to) respondError('The start date must be on or before the end date.', null, 400);
    if (!array_key_exists($type, REPORT_TYPES)) respondError('Invalid report type.', null, 400);

    try {
        $report = buildReport($pdo, $type, $from, $to);
    } catch (Throwable $e) {
        error_log('Report export failed: ' . $e->getMessage());
        respondError('Could not build this report.', null, 500);
    }

    $clinic = ['name' => CLINIC_NAME, 'address' => CLINIC_ADDRESS, 'phone' => CLINIC_PHONE];
    try {
        $row = $pdo->query('SELECT clinic_name, address, phone_number FROM clinic_settings WHERE id = 1')->fetch();
        if ($row) {
            if (!empty($row['clinic_name'])) $clinic['name'] = $row['clinic_name'];
            if (!empty($row['address'])) $clinic['address'] = $row['address'];
            if (!empty($row['phone_number'])) $clinic['phone'] = $row['phone_number'];
        }
    } catch (Throwable $e) {
        // Fall back to the configured details.
    }

    $user = currentUser();
    $roles = ['super-admin' => 'Super Admin', 'secretary' => 'Secretary'];
    $generatedBy = trim((string)$user['full_name']) !== '' ? (string)$user['full_name'] : (string)$user['email'];
    if (isset($roles[$user['role']])) $generatedBy .= ' (' . $roles[$user['role']] . ')';
    $now = new DateTimeImmutable('now', new DateTimeZone('Asia/Manila'));

    // Rows exactly as the CSV export wrote them: every value, in column order.
    $rows = array_map(static fn(array $row): array => array_map(static fn($value) => $value === null ? '' : (string)$value, array_values($row)), $report['rows']);
    $total = null;
    if (!empty($report['totals'])) {
        $totals = $report['totals'];
        if (isset($totals['column'])) {
            $sum = 0;
            foreach ($report['rows'] as $row) $sum += (int)($row[$totals['column']] ?? 0);
            $total = [(string)$totals['label'], (string)$sum];
        } elseif (isset($totals['count'])) {
            $total = [(string)$totals['label'], (string)$totals['count']];
        }
    }

    return [
        'report' => $report,
        'from' => $from,
        'to' => $to,
        'clinic' => $clinic,
        'meta' => [
            'clinic' => (string)$clinic['name'],
            'title' => (string)$report['title'],
            'period' => $from . ' to ' . $to,
            'generated' => $now->format('Y-m-d H:i') . ' (Philippine time)',
            'generated_by' => $generatedBy,
        ],
        'rows' => $rows,
        'total' => $total,
        'slug' => trim(strtolower((string)preg_replace('/[^A-Za-z0-9]+/', '-', $report['title'])), '-') . '_' . $from . '_to_' . $to,
    ];
}

/** Send a file download with no caching. */
function sendExportFile(string $bytes, string $contentType, string $filename): void
{
    header('Content-Type: ' . $contentType);
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    header('Content-Length: ' . strlen($bytes));
    header('Cache-Control: no-store, no-cache, must-revalidate');
    header('Pragma: no-cache');
    header('X-Content-Type-Options: nosniff');
    echo $bytes;
    exit;
}

/** Report as a restricted, print-ready A4 PDF. */
function buildReportPdf(array $context): string
{
    $meta = $context['meta'];
    $clinic = $context['clinic'];
    $headers = array_values($context['report']['headers']);
    $rows = $context['rows'];
    $pdf = new PdfDocument(['Title' => $meta['title'], 'Author' => $meta['clinic'], 'Subject' => $meta['period'], 'Creator' => $meta['generated_by']]);
    $pdf->restrict(exportProtectionPassword());
    $hasLogo = $pdf->useJpeg(dirname(__DIR__) . '/brand-icon.png');

    $left = 42.0;
    $right = PdfDocument::W - 42.0;
    $width = $right - $left;
    $teal = [20, 120, 102];
    $ink = [31, 42, 48];
    $muted = [85, 99, 106];
    $size = 9.5;
    $rowPad = 6.0;
    $lineGap = 12.0;

    // Column widths: share the page by the longest text in each column (min 60pt).
    $count = max(1, count($headers));
    $natural = [];
    foreach ($headers as $i => $header) {
        $longest = PdfDocument::width((string)$header, $size, true);
        foreach ($rows as $row) $longest = max($longest, PdfDocument::width((string)($row[$i] ?? ''), $size));
        $natural[$i] = min(260, max(60, $longest + 2 * $rowPad));
    }
    // Short columns keep their full width; only the long ones share what is left.
    $columns = $natural;
    if (array_sum($natural) > $width) {
        $fixed = [];
        do {
            $flexible = array_diff_key($natural, $fixed);
            $share = ($width - array_sum($fixed)) / max(1, count($flexible));
            $changed = false;
            foreach ($flexible as $i => $w) {
                if ($w <= $share) { $fixed[$i] = $w; $changed = true; }
            }
        } while ($changed && count($fixed) < count($natural));
        $flexible = array_diff_key($natural, $fixed);
        $room = $width - array_sum($fixed);
        $flexTotal = max(1, array_sum($flexible));
        foreach ($natural as $i => $w) $columns[$i] = isset($fixed[$i]) ? $w : $w / $flexTotal * $room;
    } else {
        $scale = $width / max(1, array_sum($natural));
        $columns = array_map(static fn($w) => $w * $scale, $natural);
    }
    ksort($columns);
    $numeric = [];
    foreach ($headers as $i => $header) {
        $numeric[$i] = $rows && count(array_filter($rows, static fn($r) => preg_match('/^-?\d+(\.\d+)?$/', (string)($r[$i] ?? '')) === 1)) === count($rows);
    }

    $drawTableHeader = static function (PdfDocument $pdf, float $y) use ($headers, $columns, $left, $width, $teal, $size, $rowPad, $numeric): float {
        $pdf->rect($left, $y, $width, 22, $teal);
        $x = $left;
        foreach ($headers as $i => $header) {
            $label = PdfDocument::fit((string)$header, $columns[$i] - 2 * $rowPad, $size, true);
            if ($numeric[$i]) $pdf->text($x + $columns[$i] - $rowPad, $y + 14.5, $label, $size, true, [255, 255, 255], 'right');
            else $pdf->text($x + $rowPad, $y + 14.5, $label, $size, true, [255, 255, 255]);
            $x += $columns[$i];
        }
        return $y + 22;
    };

    // First page header block
    $pdf->addPage();
    $y = 40.0;
    $textLeft = $left;
    if ($hasLogo) { $pdf->drawImage($left, $y, 44, 44); $textLeft = $left + 56; }
    $pdf->text($textLeft, $y + 17, $meta['clinic'], 16, true, $teal);
    $pdf->text($textLeft, $y + 32, PdfDocument::fit(trim($clinic['address'] . ($clinic['phone'] ? '  |  ' . $clinic['phone'] : '')), $right - $textLeft, 9), 9, false, $muted);
    $y += 62;
    $pdf->line($left, $y, $right, $y, [20, 120, 102], 1.2);
    $y += 26;
    $pdf->text($left, $y, $meta['title'], 15, true, $ink);
    $y += 20;
    foreach ([['Date range', $meta['period']], ['Date generated', $meta['generated']], ['Generated by', $meta['generated_by']]] as [$label, $value]) {
        $pdf->text($left, $y, $label, 9.5, true, $muted);
        $pdf->text($left + 96, $y, PdfDocument::fit($value, $width - 96, 9.5), 9.5, false, $ink);
        $y += 14;
    }
    $y += 10;
    $y = $drawTableHeader($pdf, $y);

    $bottom = PdfDocument::H - 60;
    if (!$rows) {
        $pdf->text($left + $rowPad, $y + 18, 'No records found for the selected dates.', $size, false, $muted);
        $y += 28;
    }
    foreach ($rows as $index => $row) {
        $cellLines = [];
        $lines = 1;
        foreach ($headers as $i => $header) {
            $cellLines[$i] = PdfDocument::wrap((string)($row[$i] ?? ''), $columns[$i] - 2 * $rowPad, $size);
            $lines = max($lines, count($cellLines[$i]));
        }
        $height = $lines * $lineGap + 2 * $rowPad - 2;
        if ($y + $height > $bottom) {
            $pdf->addPage();
            $y = $drawTableHeader($pdf, 40.0);
        }
        if ($index % 2 === 1) $pdf->rect($left, $y, $width, $height, [244, 249, 247]);
        $x = $left;
        foreach ($headers as $i => $header) {
            foreach ($cellLines[$i] as $n => $text) {
                $baseline = $y + $rowPad + 8 + $n * $lineGap;
                if ($numeric[$i]) $pdf->text($x + $columns[$i] - $rowPad, $baseline, $text, $size, false, $ink, 'right');
                else $pdf->text($x + $rowPad, $baseline, $text, $size, false, $ink);
            }
            $x += $columns[$i];
        }
        $y += $height;
        $pdf->line($left, $y, $right, $y);
    }
    if ($context['total']) {
        if ($y + 30 > $bottom) { $pdf->addPage(); $y = 40.0; }
        $y += 6;
        $pdf->rect($left, $y, $width, 22, [229, 243, 238]);
        $pdf->text($left + $rowPad, $y + 14.5, $context['total'][0], 10, true, $ink);
        $pdf->text($right - $rowPad, $y + 14.5, $context['total'][1], 10, true, $ink, 'right');
    }

    $pdf->eachPage(static function (PdfDocument $pdf, int $page, int $total) use ($left, $right, $meta, $muted): void {
        $y = PdfDocument::H - 34;
        $pdf->line($left, $y - 12, $right, $y - 12);
        $pdf->text($left, $y, PdfDocument::fit($meta['clinic'] . ' - ' . $meta['title'] . ' - ' . $meta['period'], 380, 8), 8, false, $muted);
        $pdf->text($right, $y, 'Page ' . $page . ' of ' . $total, 8, false, $muted, 'right');
    });
    return $pdf->output();
}
