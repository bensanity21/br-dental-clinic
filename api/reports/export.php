<?php
// api/reports/export.php - Download a report as a protected Excel workbook (.xlsx)
// GET: ?from=YYYY-MM-DD&to=YYYY-MM-DD&type=...
// Replaces the old CSV download: same filters and rows, but every cell is
// locked and the sheet and workbook structure are protected, so the report
// opens read-only in Excel. The protection password stays on the server.
require_once '../../includes/report_export.php';
require_once '../../includes/xlsx_writer.php';

$context = reportExportContext($pdo);
try {
    $bytes = buildProtectedXlsx(
        $context['meta'],
        array_values($context['report']['headers']),
        $context['rows'],
        $context['total'],
        exportProtectionPassword(),
        $context['report']['title']
    );
} catch (Throwable $e) {
    error_log('Excel export failed: ' . $e->getMessage());
    respondError('Could not build this report.', null, 500);
}
sendExportFile($bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', $context['slug'] . '.xlsx');
