<?php
// api/dentists/list.php - List all dentists (public)
// GET only
require_once '../../includes/db.php';
require_once '../../includes/response.php';
try {

$stmt = $pdo->query("
    SELECT id, full_name, specialization
    FROM dentists
    ORDER BY full_name ASC
");
$dentists = $stmt->fetchAll();

respondSuccess('Dentists retrieved', $dentists);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
