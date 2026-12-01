<?php
// api/not-found.php - JSON 404 for unknown API paths (rewritten by .htaccess).
http_response_code(404);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
echo json_encode([
    'success' => false,
    'message' => 'This feature is unavailable (endpoint not found).',
    'data' => null,
]);
