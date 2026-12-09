<?php
// HTML page guard for the patient and administrator portal shells.
require_once __DIR__ . '/auth.php';

function requirePortalPageRole($requiredRole): void
{
    $allowedRoles = is_array($requiredRole) ? $requiredRole : [$requiredRole];
    if (!$allowedRoles || array_diff($allowedRoles, ['patient', 'super-admin', 'secretary'])) {
        http_response_code(500);
        exit('Portal role configuration error.');
    }

    $scriptDirectory = dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/'));
    $appPrefix = ($scriptDirectory === '.' || $scriptDirectory === DIRECTORY_SEPARATOR)
        ? ''
        : rtrim(str_replace('\\', '/', $scriptDirectory), '/');
    $loginPath = $appPrefix . '/login';

    // Reuse the same DB-backed role, verification, MFA, timeout, and password
    // epoch checks as API routes; unauthenticated HTML requests redirect to sign-in.
    requireLogin($loginPath);

    $currentRole = (string)($_SESSION['role'] ?? '');
    if (!in_array($currentRole, $allowedRoles, true)
        && in_array($currentRole, ['patient', 'super-admin', 'secretary'], true)) {
        // Staff who open the patient portal (or patients who open the staff
        // portal) should land in their own portal instead of seeing a 403.
        $ownPortal = $currentRole === 'patient' ? '/patient' : '/admin';
        header('Location: ' . $appPrefix . $ownPortal, true, 302);
        exit;
    }

    if (!in_array($currentRole, $allowedRoles, true)) {
        http_response_code(403);
        header('Content-Type: text/html; charset=utf-8');
        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
        echo '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access denied</title><body><main><h1>Access denied</h1><p>This portal is not available for your account.</p><a href="' . htmlspecialchars($appPrefix . '/', ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '">Return to BR Dental Clinic</a></main></body></html>';
        exit;
    }

    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
}
