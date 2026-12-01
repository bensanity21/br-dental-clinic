<?php
// includes/response.php - Consistent JSON API response helper
// ============================================================
// Every endpoint returns: { "success": bool, "message": string, "data": mixed }

if (!function_exists('respond')) {
    function respond($data, $httpCode = 200) {
        http_response_code($httpCode);
        header('Content-Type: application/json; charset=utf-8');
        // Session, PHI and auth payloads must never land in a shared/browser
        // cache. Public endpoints that opt into caching (settings/public.php)
        // set Cache-Control before calling respond(); do not overwrite that.
        if (!headers_sent()) {
            $hasCacheControl = false;
            foreach (headers_list() as $headerLine) {
                if (stripos($headerLine, 'Cache-Control:') === 0) {
                    $hasCacheControl = true;
                    break;
                }
            }
            if (!$hasCacheControl) {
                header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
                header('Pragma: no-cache');
            }
        }
        echo json_encode($data);
        exit;
    }
}

if (!function_exists('respondSuccess')) {
    function respondSuccess($message = 'OK', $data = null, $httpCode = 200, $meta = null) {
        $response = ['success' => true, 'message' => $message, 'data' => $data];
        if (is_array($meta) && $meta) {
            $response['meta'] = $meta;
            // Legacy clients and the API suite also read keys (e.g. pagination)
            // at the top level of the JSON body.
            foreach ($meta as $key => $value) {
                if (!array_key_exists($key, $response)) {
                    $response[$key] = $value;
                }
            }
        }
        respond($response, $httpCode);
    }
}

if (!function_exists('respondError')) {
    function respondError($message = 'Error', $data = null, $httpCode = 400) {
        respond(['success' => false, 'message' => $message, 'data' => $data], $httpCode);
    }
}

/**
 * Guard for pre-authentication mutating endpoints (login, signup, reset, resend).
 *
 * Blocks classic cross-site form CSRF without requiring a bootstrap token:
 *  - requires application/json (HTML forms cannot set this without a CORS preflight)
 *  - rejects a mismatched Origin header when the browser sends one
 *
 * curl/test clients that omit Origin are allowed; browsers always send Origin
 * on cross-origin POST.
 */
if (!function_exists('requireSameOriginJsonMutation')) {
    function requireSameOriginJsonMutation(): void
    {
        $method = (string)($_SERVER['REQUEST_METHOD'] ?? 'GET');
        if (!in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
            return;
        }

        $contentType = (string)($_SERVER['CONTENT_TYPE'] ?? '');
        if (stripos($contentType, 'application/json') === false) {
            respondError('Content-Type must be application/json.', null, 415);
        }

        $origin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
        if ($origin === '' || $origin === 'null') {
            // No Origin: non-browser client (tests/curl) or same-origin GET-like
            // tooling. Cross-site browser POSTs always include Origin.
            return;
        }

        $originHost = parse_url($origin, PHP_URL_HOST);
        $originPort = parse_url($origin, PHP_URL_PORT);
        $hostHeader = (string)($_SERVER['HTTP_HOST'] ?? '');
        $reqHost = $hostHeader;
        $reqPort = null;
        if (str_contains($hostHeader, ':')) {
            [$reqHost, $portPart] = explode(':', $hostHeader, 2);
            $reqPort = (int)$portPart;
        }
        if ($reqPort === null) {
            $reqPort = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 443 : 80;
        }
        if ($originPort === null) {
            $originScheme = strtolower((string)parse_url($origin, PHP_URL_SCHEME));
            $originPort = $originScheme === 'https' ? 443 : 80;
        }

        if (!is_string($originHost) || !hash_equals(strtolower($reqHost), strtolower($originHost))
            || (int)$originPort !== (int)$reqPort) {
            respondError('Cross-origin request blocked.', null, 403);
        }
    }
}
