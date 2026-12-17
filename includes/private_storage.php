<?php
// Private uploaded files live outside the public document root in production.
// Local XAMPP keeps the existing protected private-storage/ directory.

function brPrivatePathIsWithin(string $path, string $parent): bool
{
    $path = strtolower(rtrim(str_replace('\\', '/', $path), '/') . '/');
    $parent = strtolower(rtrim(str_replace('\\', '/', $parent), '/') . '/');
    return str_starts_with($path, $parent);
}

function brPrivateStorageDirectory(string $category): string
{
    static $baseDirectory = null;
    if (!in_array($category, ['clinical-images', 'service-images'], true)) {
        throw new InvalidArgumentException('Invalid private storage category.');
    }

    $production = (getenv('APP_ENV') ?: 'development') === 'production';
    if ($baseDirectory === null) {
        $configured = trim((string)(getenv('BR_DENTAL_PRIVATE_STORAGE_PATH') ?: ''));
        if ($production && $configured === '') {
            throw new RuntimeException('BR_DENTAL_PRIVATE_STORAGE_PATH must point outside the document root in production.');
        }
        $candidate = $configured !== '' ? $configured : dirname(__DIR__) . DIRECTORY_SEPARATOR . 'private-storage';
        if ($production && !is_dir($candidate)) {
            throw new RuntimeException('The configured private storage directory does not exist.');
        }
        if (!$production && !is_dir($candidate) && !mkdir($candidate, 0750, true) && !is_dir($candidate)) {
            throw new RuntimeException('Private storage could not be created.');
        }
        $resolved = realpath($candidate);
        if ($resolved === false) throw new RuntimeException('Private storage path could not be resolved.');
        if ($production) {
            $documentRoot = realpath((string)($_SERVER['DOCUMENT_ROOT'] ?? ''));
            if ($documentRoot === false || brPrivatePathIsWithin($resolved, $documentRoot)) {
                throw new RuntimeException('Production private storage must be outside the document root.');
            }
        }
        $baseDirectory = $resolved;
    }

    $directory = $baseDirectory . DIRECTORY_SEPARATOR . $category;
    if (!is_dir($directory) && !mkdir($directory, 0750, true) && !is_dir($directory)) {
        throw new RuntimeException('Private storage is unavailable.');
    }
    $resolvedDirectory = realpath($directory);
    if ($resolvedDirectory === false) throw new RuntimeException('Private storage path could not be resolved.');
    if ($production) {
        $documentRoot = realpath((string)($_SERVER['DOCUMENT_ROOT'] ?? ''));
        if ($documentRoot === false || brPrivatePathIsWithin($resolvedDirectory, $documentRoot)) {
            throw new RuntimeException('Production private storage must be outside the document root.');
        }
    }
    return $resolvedDirectory;
}

function brPrivateStorageFile(string $category, string $storageName): string
{
    if (!preg_match('/^[a-f0-9]{64}$/', $storageName)) {
        throw new InvalidArgumentException('Invalid private storage file name.');
    }
    return brPrivateStorageDirectory($category) . DIRECTORY_SEPARATOR . $storageName;
}
