<?php
// api/reports/export-pdf.php - Download a report as a print-ready PDF.
// Same filters and rows as the Excel export. Opening and printing are allowed;
// editing and copying are restricted (PDF permissions, owner password kept on
// the server).
require_once '../../includes/report_export.php';

$context = reportExportContext($pdo);
try {
    $bytes = buildReportPdf($context);
} catch (Throwable $e) {
    error_log('PDF report export failed: ' . $e->getMessage());
    respondError('Could not build this report.', null, 500);
}
sendExportFile($bytes, 'application/pdf', $context['slug'] . '.pdf');
