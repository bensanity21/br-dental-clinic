<?php
// Get or update the signed-in patient's display preferences (theme + font scale).
// GET  -> { ui_theme, ui_font_scale }
// PATCH { ui_theme: "light"|"dark", ui_font_scale: number 0.85–1.35 }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['patient']);
$user = currentUser();

const UI_THEMES = ['light', 'dark'];
const UI_FONT_MIN = 0.85;
const UI_FONT_MAX = 1.35;

try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $stmt = $pdo->prepare('SELECT ui_theme, ui_font_scale FROM users WHERE id = ? LIMIT 1');
        $stmt->execute([$user['id']]);
        $row = $stmt->fetch();
        $theme = $row && in_array($row['ui_theme'], UI_THEMES, true) ? $row['ui_theme'] : 'light';
        $scale = $row ? (float)$row['ui_font_scale'] : 1.0;
        if ($scale < UI_FONT_MIN || $scale > UI_FONT_MAX) {
            $scale = 1.0;
        }
        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
        respondSuccess('Display preferences retrieved', [
            'ui_theme' => $theme,
            'ui_font_scale' => round($scale, 2),
        ]);
    }

    if ($_SERVER['REQUEST_METHOD'] !== 'PATCH') {
        header('Allow: GET, PATCH');
        respondError('Method not allowed.', null, 405);
    }

    $data = json_decode(file_get_contents('php://input'), true);
    if (!is_array($data)) {
        respondError('Invalid request body.', null, 400);
    }

    $theme = $data['ui_theme'] ?? null;
    $scale = $data['ui_font_scale'] ?? null;

    if (!is_string($theme) || !in_array($theme, UI_THEMES, true)) {
        respondError('Choose light or dark mode.', null, 400);
    }
    if (!is_numeric($scale)) {
        respondError('Choose a font size between 85% and 135%.', null, 400);
    }
    $scale = (float)$scale;
    if ($scale < UI_FONT_MIN || $scale > UI_FONT_MAX) {
        respondError('Choose a font size between 85% and 135%.', null, 400);
    }
    $scale = round($scale, 2);

    $stmt = $pdo->prepare('UPDATE users SET ui_theme = ?, ui_font_scale = ? WHERE id = ? AND role = \'patient\'');
    $stmt->execute([$theme, $scale, $user['id']]);
    if ($stmt->rowCount() === 0) {
        // Values already identical — still return success for the UI.
    }

    respondSuccess('Display preferences saved', [
        'ui_theme' => $theme,
        'ui_font_scale' => $scale,
    ]);
} catch (Throwable $e) {
    error_log('Patient appearance preference request failed: ' . $e->getMessage());
    respondError('We could not save your display settings. Please try again.', null, 500);
}
