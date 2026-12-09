<?php
// Service add-on catalog. Secretaries can view it; only super-admins manage it.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireRole(['super-admin', 'secretary']);
$user = currentUser();
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
if ($method === 'GET') {
    $serviceId = filter_var($_GET['service_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    $params = [];
    $where = 'is_active = 1';
    if ($serviceId) { $where .= ' AND (service_id IS NULL OR service_id = ?)'; $params[] = $serviceId; }
    $stmt = $pdo->prepare("SELECT id, service_id, name, amount FROM service_addons WHERE $where ORDER BY name, id");
    $stmt->execute($params);
    respondSuccess('Available add-ons retrieved.', $stmt->fetchAll());
}
if (!in_array($method, ['POST', 'PATCH'], true)) respondError('Method not allowed.', null, 405);
requireRole(['super-admin']);
$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Invalid request body.', null, 400);
if ($method === 'POST') {
    $name = trim((string)($data['name'] ?? ''));
    $amount = $data['amount'] ?? null;
    $serviceId = ($data['service_id'] ?? '') === '' ? null : filter_var($data['service_id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (strlen($name) < 2 || strlen($name) > 120 || !is_numeric($amount) || !is_finite((float)$amount) || (float)$amount < 0 || (float)$amount > 1000000 || (($data['service_id'] ?? '') !== '' && !$serviceId)) respondError('Enter a name, valid PHP amount, and optional service.', null, 422);
    if ($serviceId) { $check = $pdo->prepare('SELECT id FROM services WHERE id = ?'); $check->execute([$serviceId]); if (!$check->fetchColumn()) respondError('Selected service was not found.', null, 404); }
    $stmt = $pdo->prepare('INSERT INTO service_addons (service_id, name, amount, created_by) VALUES (?, ?, ?, ?)');
    $stmt->execute([$serviceId, $name, round((float)$amount, 2), (int)$user['id']]);
    $id = (int)$pdo->lastInsertId();
    logActivity($pdo, 'transaction.addon.create', 'service_addons', $id, 'Service add-on created.');
    respondSuccess('Add-on created.', ['id' => $id], 201);
}
$id = filter_var($data['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$id || !array_key_exists('is_active', $data)) respondError('A valid add-on and active state are required.', null, 422);
$active = filter_var($data['is_active'], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
if ($active === null) respondError('Invalid active state.', null, 422);
$stmt = $pdo->prepare('UPDATE service_addons SET is_active = ? WHERE id = ?');
$stmt->execute([$active ? 1 : 0, $id]);
if (!$stmt->rowCount()) { $check = $pdo->prepare('SELECT id FROM service_addons WHERE id = ?'); $check->execute([$id]); if (!$check->fetchColumn()) respondError('Add-on not found.', null, 404); }
logActivity($pdo, 'transaction.addon.update', 'service_addons', (int)$id, 'Service add-on availability changed.', ['is_active' => $active]);
respondSuccess('Add-on updated.', ['id' => $id, 'is_active' => $active]);
