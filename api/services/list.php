<?php
// api/services/list.php - List active services (public, no login)
// GET only. Inactive services stay in the database but are hidden from
// patients and from the booking form.
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/service_images.php';
try {

    // Optional paging (?page=&limit=&q=) for the Services card grid; without
    // ?page the full list is returned exactly as before (booking forms use it).
    if (isset($_GET['page'])) {
        $pageRaw = $_GET['page']; $limitRaw = $_GET['limit'] ?? '9'; $qRaw = $_GET['q'] ?? '';
        if (!is_string($pageRaw) || !ctype_digit($pageRaw) || !is_string($limitRaw) || !ctype_digit($limitRaw) || !is_string($qRaw)) {
            respondError('Page and limit must be positive integers.', null, 400);
        }
        $limit = min(100, max(1, (int)$limitRaw));
        $q = mb_substr(trim($qRaw), 0, 100);
        $conditions = ["is_active = 1"];
        $args = [];
        if ($q !== '') {
            $conditions[] = '(service_name LIKE ? OR description LIKE ?)';
            $like = '%' . addcslashes($q, '%_\\') . '%';
            $args = [$like, $like];
        }
        $whereSql = $conditions ? ' WHERE ' . implode(' AND ', $conditions) : '';
        $countStmt = $pdo->prepare('SELECT COUNT(*) FROM services' . $whereSql);
        $countStmt->execute($args);
        $total = (int)$countStmt->fetchColumn();
        $totalPages = max(1, (int)ceil($total / $limit));
        $page = min(max(1, (int)$pageRaw), $totalPages);
        $offset = ($page - 1) * $limit;
        $pageStmt = $pdo->prepare("SELECT id, service_name, description, price, duration_minutes, " . serviceImageUrlSelect($pdo) . " FROM services" . $whereSql . " ORDER BY service_name ASC LIMIT $limit OFFSET $offset");
        $pageStmt->execute($args);
        respondSuccess('Services retrieved', $pageStmt->fetchAll(), 200, [
            'pagination' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'total_pages' => $totalPages],
        ]);
    }

$stmt = $pdo->query("
    SELECT id, service_name, description, price, duration_minutes,
           " . serviceImageUrlSelect($pdo) . "
    FROM services
    WHERE is_active = 1
    ORDER BY service_name ASC
");
$services = $stmt->fetchAll();

respondSuccess('Services retrieved', $services);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
