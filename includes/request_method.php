<?php
// Some shared hosts (InfinityFree's free plan, for example) only accept GET and
// POST. The browser therefore sends edits and deletes as POST and names the real
// method in a header. Only a POST can be renamed, and only to these methods, so
// every login, role and CSRF check still applies: they treat all four the same.
// Another website cannot send this header without permission from this server.

function brEffectiveRequestMethod(array $server): string
{
    $method = strtoupper((string)($server['REQUEST_METHOD'] ?? 'GET'));
    $wanted = strtoupper(trim((string)($server['HTTP_X_HTTP_METHOD_OVERRIDE'] ?? '')));
    if ($method === 'POST' && in_array($wanted, ['PUT', 'PATCH', 'DELETE'], true)) return $wanted;
    return $method;
}

if (isset($_SERVER['REQUEST_METHOD'])) $_SERVER['REQUEST_METHOD'] = brEffectiveRequestMethod($_SERVER);
