<?php
// Insert an in-app notification, respecting the patient's saved preference.
// $linkType / $linkId say which record the notification is about
// ('appointment', 'record', ...), so a click can open and highlight it.
function createInAppNotification(PDO $pdo, int $userId, string $message, ?int &$notificationId = null, ?string $linkType = null, ?int $linkId = null): bool {
    $notificationId = null;
    $stmt = $pdo->prepare("SELECT u.role, p.in_app_enabled
        FROM users u LEFT JOIN patient_notification_preferences p ON p.patient_id = u.id
        WHERE u.id = ? LIMIT 1");
    $stmt->execute([$userId]);
    $recipient = $stmt->fetch();
    if (!$recipient) return false;
    if ($recipient['role'] === 'patient' && $recipient['in_app_enabled'] !== null && (int)$recipient['in_app_enabled'] === 0) {
        return false;
    }
    if ($linkType === null || $linkId === null || $linkId < 1) { $linkType = null; $linkId = null; }
    $stmt = $pdo->prepare('INSERT INTO notifications (user_id, message, is_read, link_type, link_id) VALUES (?, ?, 0, ?, ?)');
    $stmt->execute([$userId, $message, $linkType, $linkId]);
    $notificationId = (int)$pdo->lastInsertId();
    return true;
}

// Same as createInAppNotification, for callers that do not need the new id.
function createLinkedNotification(PDO $pdo, int $userId, string $message, string $linkType, int $linkId): bool {
    $unused = null;
    return createInAppNotification($pdo, $userId, $message, $unused, $linkType, $linkId);
}
