<?php
// api/dentists/list.php - List all dentists (public)
// GET only
require_once '../../includes/db.php';
require_once '../../includes/response.php';

$stmt = $pdo->query("
    SELECT id, full_name, specialization
    FROM dentists
    ORDER BY full_name ASC
");
$dentists = $stmt->fetchAll();

respondSuccess('Dentists retrieved', $dentists);
