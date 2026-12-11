<?php
// CRM follow-up / recall tasks (super-admin and secretary).
// GET    -> list (optional ?status=open|done|cancelled&patient_id=)
// POST   -> create { title, notes?, due_date?, patient_id?, appointment_id? }
// PATCH  -> update { id, status?, title?, notes?, due_date? }
require_once '../includes/auth.php';
require_once '../includes/response.php';
require_once '../includes/db.php';
require_once '../includes/activity.php';
require_once '../includes/notifications.php';

requireLogin();
requireRole(['super-admin', 'secretary']);
$user = currentUser();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$allowedStatus = ['open', 'done', 'cancelled'];

function followUpValidateDate(?string $date): bool
{
    if ($date === null || $date === '') return true;
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
    return $d && $d->format('Y-m-d') === $date;
}

try {
    if ($method === 'GET') {
        $status = (string)($_GET['status'] ?? '');
        $patientId = filter_var($_GET['patient_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        $where = ['1=1'];
        $params = [];
        if ($status !== '') {
            if (!in_array($status, $allowedStatus, true)) {
                respondError('Invalid status filter.', null, 400);
            }
            $where[] = 'f.status = ?';
            $params[] = $status;
        }
        if ($patientId) {
            $where[] = 'f.patient_id = ?';
            $params[] = $patientId;
        }
        // Archive-style filters: free-text search and a due-date range.
        $search = $_GET['q'] ?? '';
        if (!is_string($search)) respondError('Search must be text.', null, 400);
        $search = trim($search);
        if (strlen($search) > 100) respondError('Search must be 100 characters or fewer.', null, 400);
        if ($search !== '') {
            $needle = '%' . addcslashes($search, '%_\\') . '%';
            $where[] = '(f.title LIKE ? OR f.notes LIKE ? OR p.full_name LIKE ?)';
            array_push($params, $needle, $needle, $needle);
        }
        $dateFrom = (string)($_GET['date_from'] ?? '');
        $dateTo = (string)($_GET['date_to'] ?? '');
        if (!followUpValidateDate($dateFrom) || !followUpValidateDate($dateTo) || ($dateFrom !== '' && $dateTo !== '' && $dateFrom > $dateTo)) {
            respondError('Date filters must be valid dates in YYYY-MM-DD order.', null, 400);
        }
        if ($dateFrom !== '') { $where[] = 'f.due_date >= ?'; $params[] = $dateFrom; }
        if ($dateTo !== '') { $where[] = 'f.due_date <= ?'; $params[] = $dateTo; }
        $pageRaw = $_GET['page'] ?? '1';
        $limitRaw = $_GET['limit'] ?? '25';
        if (!is_string($pageRaw) || !ctype_digit($pageRaw) || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
            respondError('Page and limit must be positive integers.', null, 400);
        }
        $page = max(1, (int)$pageRaw);
        $limit = min(100, max(1, (int)$limitRaw));
        $whereSql = implode(' AND ', $where);
        $count = $pdo->prepare("SELECT COUNT(*) FROM follow_up_tasks f LEFT JOIN users p ON f.patient_id = p.id WHERE $whereSql");
        $count->execute($params);
        $total = (int)$count->fetchColumn();
        $totalPages = max(1, (int)ceil($total / $limit));
        $page = min($page, $totalPages);
        // focus_id (from a notification): open the page that holds this row.
        $focusRaw = $_GET['focus_id'] ?? '';
        if ($focusRaw !== '' && (!is_string($focusRaw) || !ctype_digit($focusRaw) || (int)$focusRaw < 1)) respondError('focus_id must be a positive integer.', null, 400);
        if ($focusRaw !== '') {
            $position = $pdo->prepare("SELECT x.rn FROM (
                    SELECT f.id, ROW_NUMBER() OVER (ORDER BY CASE f.status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
                        f.due_date IS NULL, f.due_date ASC, f.id DESC) AS rn
                    FROM follow_up_tasks f LEFT JOIN users p ON f.patient_id = p.id
                    WHERE $whereSql
                ) x WHERE x.id = ? LIMIT 1");
            $position->execute(array_merge($params, [(int)$focusRaw]));
            $rowNumber = (int)$position->fetchColumn();
            if ($rowNumber > 0) $page = (int)ceil($rowNumber / $limit);
        }
        $offset = ($page - 1) * $limit;
        $stmt = $pdo->prepare("
            SELECT f.id, f.patient_id, f.appointment_id, f.title, f.notes, f.due_date,
                   f.status, f.created_at, f.completed_at,
                   p.full_name AS patient_name,
                   a.appointment_date, a.time_slot
            FROM follow_up_tasks f
            LEFT JOIN users p ON f.patient_id = p.id
            LEFT JOIN appointments a ON f.appointment_id = a.id
            WHERE $whereSql
            ORDER BY CASE f.status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
                     f.due_date IS NULL, f.due_date ASC, f.id DESC
            LIMIT $limit OFFSET $offset
        ");
        $stmt->execute($params);
        respondSuccess('Follow-up tasks retrieved', $stmt->fetchAll(), 200, [
            'pagination' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'total_pages' => $totalPages],
        ]);
        return;
    }

    if ($method === 'POST') {
        $data = json_decode(file_get_contents('php://input'), true) ?: [];
        $title = trim((string)($data['title'] ?? ''));
        $notes = isset($data['notes']) && $data['notes'] !== null ? trim((string)$data['notes']) : null;
        $dueDate = trim((string)($data['due_date'] ?? ''));
        $patientId = $data['patient_id'] ?? null;
        $appointmentId = $data['appointment_id'] ?? null;

        if ($title === '' || mb_strlen($title, 'UTF-8') > 150) {
            respondError('Enter a title of 1-150 characters.', null, 422);
        }
        if ($notes !== null && mb_strlen($notes, 'UTF-8') > 2000) {
            respondError('Notes must be 2,000 characters or fewer.', null, 422);
        }
        if (!followUpValidateDate($dueDate)) {
            respondError('Due date must be YYYY-MM-DD.', null, 400);
        }
        if ($patientId !== null && $patientId !== '' && !filter_var($patientId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])) {
            respondError('Invalid patient reference.', null, 400);
        }
        if ($appointmentId !== null && $appointmentId !== '' && !filter_var($appointmentId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])) {
            respondError('Invalid appointment reference.', null, 400);
        }
        $patientId = ($patientId === '' || $patientId === null) ? null : (int)$patientId;
        $appointmentId = ($appointmentId === '' || $appointmentId === null) ? null : (int)$appointmentId;

        if ($patientId !== null) {
            // Staff type the Patient ID shown on screen: the new-format patient
            // ID (e.g. 202601) when the patient has one, else the account number.
            $chk = $pdo->prepare("SELECT id FROM users WHERE patient_code = ? AND role = 'patient' AND archived_at IS NULL LIMIT 1");
            $chk->execute([(string)$patientId]);
            $byCode = $chk->fetchColumn();
            if ($byCode) {
                $patientId = (int)$byCode;
            } else {
                $chk = $pdo->prepare("SELECT id FROM users WHERE id = ? AND role = 'patient' AND archived_at IS NULL LIMIT 1");
                $chk->execute([$patientId]);
                if (!$chk->fetch()) respondError('Patient not found.', null, 404);
            }
        }
        if ($appointmentId !== null) {
            $chk = $pdo->prepare('SELECT id FROM appointments WHERE id = ? LIMIT 1');
            $chk->execute([$appointmentId]);
            if (!$chk->fetch()) respondError('Appointment not found.', null, 404);
        }

        $stmt = $pdo->prepare(
            "INSERT INTO follow_up_tasks (patient_id, appointment_id, title, notes, due_date, status, created_by)
             VALUES (?, ?, ?, ?, ?, 'open', ?)"
        );
        $stmt->execute([
            $patientId,
            $appointmentId,
            $title,
            $notes,
            $dueDate !== '' ? $dueDate : null,
            (int)$user['id'],
        ]);
        $newId = (int)$pdo->lastInsertId();
        logActivity($pdo, 'followup.create', 'follow_up_tasks', $newId, "Follow-up task #$newId created.");
        try {
            notifySecretaries($pdo, "New follow-up task: $title" . ($dueDate !== '' ? " (due $dueDate)" : '') . '.', 'followup', $newId, (int)$user['id']);
        } catch (Throwable $e) {
            error_log('Follow-up task notification failed: ' . $e->getMessage());
        }
        respondSuccess('Follow-up task created', ['id' => $newId, 'status' => 'open'], 201);
        return;
    }

    if ($method === 'PATCH') {
        $data = json_decode(file_get_contents('php://input'), true) ?: [];
        $id = filter_var($data['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if (!$id) respondError('Task ID required.', null, 400);

        $fields = [];
        $params = [];
        if (isset($data['status'])) {
            $status = (string)$data['status'];
            if (!in_array($status, $allowedStatus, true)) {
                respondError('Status must be open, done, or cancelled.', null, 400);
            }
            $fields[] = 'status = ?';
            $params[] = $status;
            if ($status === 'done') {
                $fields[] = 'completed_at = NOW()';
            } else {
                $fields[] = 'completed_at = NULL';
            }
        }
        if (array_key_exists('title', $data)) {
            $title = trim((string)$data['title']);
            if ($title === '' || mb_strlen($title, 'UTF-8') > 150) {
                respondError('Enter a title of 1-150 characters.', null, 422);
            }
            $fields[] = 'title = ?';
            $params[] = $title;
        }
        if (array_key_exists('notes', $data)) {
            $notes = $data['notes'] === null ? null : trim((string)$data['notes']);
            if ($notes !== null && mb_strlen($notes, 'UTF-8') > 2000) {
                respondError('Notes must be 2,000 characters or fewer.', null, 422);
            }
            $fields[] = 'notes = ?';
            $params[] = $notes;
        }
        if (array_key_exists('due_date', $data)) {
            $due = $data['due_date'] === null ? null : trim((string)$data['due_date']);
            if (!followUpValidateDate($due)) {
                respondError('Due date must be YYYY-MM-DD.', null, 400);
            }
            $fields[] = 'due_date = ?';
            $params[] = $due !== '' ? $due : null;
        }
        if (!$fields) {
            respondError('No valid fields to update.', null, 400);
        }
        $params[] = $id;
        $stmt = $pdo->prepare('UPDATE follow_up_tasks SET ' . implode(', ', $fields) . ' WHERE id = ?');
        $stmt->execute($params);
        if ($stmt->rowCount() === 0) {
            $exists = $pdo->prepare('SELECT id FROM follow_up_tasks WHERE id = ?');
            $exists->execute([$id]);
            if (!$exists->fetch()) respondError('Follow-up task not found.', null, 404);
        }
        logActivity($pdo, 'followup.update', 'follow_up_tasks', (int)$id, "Follow-up task #$id updated.");
        respondSuccess('Follow-up task updated');
        return;
    }

    header('Allow: GET, POST, PATCH');
    respondError('Method not allowed.', null, 405);
} catch (Throwable $e) {
    error_log('follow-up request failed: ' . $e->getMessage());
    if (!headers_sent()) respondError('Something went wrong. Please try again.', null, 500);
    exit;
}
