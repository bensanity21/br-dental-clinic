<?php
// Private uploaded files live outside the public document root in production.
// Local XAMPP keeps the existing protected private-storage/ directory.
// A host that gives PHP no folder outside the web root (InfinityFree) can opt in
// to that same directory with 'private_storage_in_web_folder' => true. It is
// then used only while its own deny-all .htaccess is in place.
require_once __DIR__ . '/../config/config.php';

/** Put a deny-all .htaccess in the folder, or refuse to use the folder. */
function brDenyWebAccess(string $directory): void
{
    $file = $directory . DIRECTORY_SEPARATOR . '.htaccess';
    if (!is_file($file)) @file_put_contents($file, "Require all denied\n", LOCK_EX);
    if (!is_file($file) || trim((string)@file_get_contents($file)) !== 'Require all denied') {
        throw new RuntimeException('Private storage inside the web folder is not protected by its .htaccess file.');
    }
}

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

    $production = brAppEnvironment() === 'production';
    $configured = trim(brSetting('BR_DENTAL_PRIVATE_STORAGE_PATH', 'private_storage_path'));
    // A configured path always wins and must still be outside the web folder.
    $insideWebFolder = $configured === ''
        && brSetting('BR_DENTAL_PRIVATE_STORAGE_IN_WEB_FOLDER', 'private_storage_in_web_folder') === '1';
    if ($baseDirectory === null) {
        if ($production && $configured === '' && !$insideWebFolder) {
            throw new RuntimeException('BR_DENTAL_PRIVATE_STORAGE_PATH must point outside the document root in production.');
        }
        $candidate = $configured !== '' ? $configured : dirname(__DIR__) . DIRECTORY_SEPARATOR . 'private-storage';
        if ($production && !$insideWebFolder && !is_dir($candidate)) {
            throw new RuntimeException('The configured private storage directory does not exist.');
        }
        if (!is_dir($candidate) && !mkdir($candidate, 0750, true) && !is_dir($candidate)) {
            throw new RuntimeException('Private storage could not be created.');
        }
        $resolved = realpath($candidate);
        if ($resolved === false) throw new RuntimeException('Private storage path could not be resolved.');
        if ($production && $insideWebFolder) {
            brDenyWebAccess($resolved);
        } elseif ($production) {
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
    if ($production && !$insideWebFolder) {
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
