<?php
// One-time CLI migration: give the clinic's original services a stored image.
//
// Until now these services had no image saved (services.image_name was NULL);
// their pictures were picked in the browser by guessing from the service name.
// This copies each picture from assets/services into private image storage
// (the same place admin uploads go) and saves its file name on the service,
// so the patient portal shows images from the service data itself.
//
// Safe to re-run: only services whose image_name is still NULL and whose name
// matches exactly are touched. Back up the database before running it.
//
//   php database/migrate-service-image-backfill.php            (preview only)
//   php database/migrate-service-image-backfill.php --apply    (make changes)
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';

$apply = in_array('--apply', $argv, true);
$assets = dirname(__DIR__) . '/assets/services/';
$storage = dirname(__DIR__) . '/private-storage/service-images';

// Exact service names from the clinic's original catalog => picture file.
$pictures = [
    'Dental Cleaning (Prophylaxis)' => 'dental-cleaning.jpg',
    'Fluoride Application' => 'fluoride-application.jpg',
    'Composite Filling' => 'composite-filling.jpg',
    'Tooth Extraction' => 'tooth-extraction.jpg',
    'Removal of Impacted Molar' => 'removal-of-impacted-molar.webp',
    'Complete Dentures' => 'complete-dentures.jpg',
    'Partial Dentures' => 'partial-dentures.jpg',
    'Dental Crowns' => 'dental-crowns.jpg',
    'Orthodontic Treatment' => 'orthodontic-treatment.jpg',
];

$hasColumn = $pdo->query("SHOW COLUMNS FROM services LIKE 'image_name'")->fetch();
if (!$hasColumn) {
    fwrite(STDERR, "services.image_name is missing. Apply database/migrate-service-images.sql first.\n");
    exit(1);
}
if ($apply && !is_dir($storage) && !mkdir($storage, 0750, true) && !is_dir($storage)) {
    fwrite(STDERR, "Could not create $storage\n");
    exit(1);
}

$rows = $pdo->query('SELECT id, service_name FROM services WHERE image_name IS NULL ORDER BY id')->fetchAll();
$update = $pdo->prepare('UPDATE services SET image_name = ? WHERE id = ? AND image_name IS NULL');
$done = 0;
foreach ($rows as $row) {
    $file = $pictures[(string)$row['service_name']] ?? null;
    if ($file === null) {
        echo "skip  #{$row['id']} {$row['service_name']} (no original picture; upload one from Edit Service)\n";
        continue;
    }
    $source = $assets . $file;
    $mime = is_file($source) ? (new finfo(FILEINFO_MIME_TYPE))->file($source) : '';
    if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) {
        echo "skip  #{$row['id']} {$row['service_name']} ($file missing or not an image)\n";
        continue;
    }
    if (!$apply) {
        echo "would #{$row['id']} {$row['service_name']} <- $file\n";
        continue;
    }
    $name = bin2hex(random_bytes(32));
    $target = $storage . DIRECTORY_SEPARATOR . $name;
    if (!copy($source, $target)) {
        fwrite(STDERR, "Could not copy $file; stopping.\n");
        exit(1);
    }
    @chmod($target, 0640);
    $update->execute([$name, $row['id']]);
    if ($update->rowCount() !== 1) {
        @unlink($target); // changed meanwhile; leave it as it is
        echo "skip  #{$row['id']} {$row['service_name']} (image was set meanwhile)\n";
        continue;
    }
    echo "saved #{$row['id']} {$row['service_name']} <- $file\n";
    $done++;
}
echo $apply ? "Done: $done service image(s) saved.\n" : "Preview only. Re-run with --apply to save these images.\n";
