<?php
// includes/activity.php - Audit trail helper
// ============================================================
// One call writes one required audit row into activity_logs. Failures must
// propagate so an enclosing transaction can roll back or the API can return
// an explicit server error instead of reporting an unaudited change as saved.

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/session.php';

if (!function_exists('logActivity')) {
    /** Drop secret values and unnecessary patient profile/clinical data from audit details. */
    function sanitizeActivityDetails(array $details): array
    {
        $sensitiveKey = '/password|token|secret|recovery|email|phone|contact|address|date[_-]?of[_-]?birth|\\bdob\\b|clinical|symptom|patient[_-]?name|full[_-]?name|record[_-]?data|notes?/i';
        $clean = [];
        foreach ($details as $key => $value) {
            if (preg_match($sensitiveKey, (string)$key)) continue;
            if (is_array($value)) {
                $clean[$key] = sanitizeActivityDetails($value);
            } elseif (is_scalar($value) || $value === null) {
                $clean[$key] = $value;
            }
        }
        return $clean;
    }

    /**
     * Record one audit entry.
     *
     * @param PDO    $pdo     Connection to write with.
     * @param string $action  Dotted action name, e.g. 'appointment.status'.
     * @param string $entity  Table the record belongs to, e.g. 'appointments'.
     * @param int|null $entityId Record id, when there is one.
     * @param string $description Short sentence shown in the UI.
     * @param array|null $details Optional structured context (before/after).
     * @param array|null $actor Optional actor override; defaults to the session user.
     */
    function logActivity(
        PDO $pdo,
        string $action,
        string $entity = '',
        ?int $entityId = null,
        string $description = '',
        ?array $details = null,
        ?array $actor = null
    ): void {
        // Prefer the session. On login the session is already set, so the
        // caller can rely on that; other callers pass $actor explicitly.
        $userId = $actor['id'] ?? ($_SESSION['user_id'] ?? null);
        $userName = $actor['name'] ?? ($_SESSION['full_name'] ?? '');
        $userRole = $actor['role'] ?? ($_SESSION['role'] ?? '');

        // Audit records can identify the patient by their internal user id;
        // avoid duplicating their name and contact/profile data in the log.
        if ($userRole === 'patient' && $userId !== null) {
            $userName = 'Patient #' . (int)$userId;
        }
        if ($details !== null) $details = sanitizeActivityDetails($details);

        $ip = $_SERVER['REMOTE_ADDR'] ?? '';

        $stmt = $pdo->prepare('
            INSERT INTO activity_logs
                (user_id, user_name, user_role, action, entity, entity_id, description, details, ip_address)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ');
        if ($stmt === false) {
            throw new RuntimeException('Could not prepare the activity log entry.');
        }
        $written = $stmt->execute([
            $userId !== null ? (int)$userId : null,
            mb_substr((string)$userName, 0, 100),
            mb_substr((string)$userRole, 0, 30),
            mb_substr($action, 0, 60),
            mb_substr($entity, 0, 40),
            $entityId,
            mb_substr($description, 0, 255),
            $details !== null ? json_encode($details, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) : null,
            mb_substr((string)$ip, 0, 45),
        ]);
        if (!$written) {
            throw new RuntimeException('Could not persist the activity log entry.');
        }
    }
}
