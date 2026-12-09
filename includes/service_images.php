<?php
// Optional service-image schema support. Keep service listings usable on
// existing clinic databases until the additive image migration is imported.
if (!function_exists('serviceImageColumnAvailable')) {
    function serviceImageColumnAvailable(PDO $pdo): bool
    {
        static $hasImageColumn = null;
        if ($hasImageColumn === null) {
            try {
                $columns = $pdo->query("SHOW COLUMNS FROM services LIKE 'image_name'");
                $hasImageColumn = $columns !== false && $columns->fetch(PDO::FETCH_ASSOC) !== false;
            } catch (Throwable $e) {
                // Older schemas (or restricted metadata permissions) should
                // still return the public service fields without images.
                $hasImageColumn = false;
            }
        }

        return $hasImageColumn;
    }
}

if (!function_exists('serviceImageUrlSelect')) {
    function serviceImageUrlSelect(PDO $pdo): string
    {
        return serviceImageColumnAvailable($pdo)
            ? "CASE WHEN image_name IS NULL THEN NULL ELSE CONCAT('api/services/image.php?id=', id) END AS image_url"
            : 'NULL AS image_url';
    }
}

