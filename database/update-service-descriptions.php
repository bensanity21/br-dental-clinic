<?php
// Optional CLI update: plainer descriptions for the clinic's original services.
// DRAFT TEXT, check it before applying. A description is only replaced while
// it still has its original wording, so anything an admin has already edited
// is left alone. Admins can also change any description from Edit Service.
//
//   php database/update-service-descriptions.php            (preview only)
//   php database/update-service-descriptions.php --apply    (make changes)
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';

$apply = in_array('--apply', $argv, true);

// service name => [original description, new draft]
$drafts = [
    'Dental Cleaning (Prophylaxis)' => [
        'Removal of plaque and tartar deposits. Professional cleaning and polishing.',
        'A cleaning that removes plaque and hardened tartar from your teeth, then polishes them smooth. It helps keep your teeth and gums healthy.',
    ],
    'Fluoride Application' => [
        'Preventive fluoride treatment to strengthen tooth enamel.',
        'Fluoride is brushed onto your teeth to strengthen the enamel and help protect them from cavities.',
    ],
    'Composite Filling' => [
        'Tooth-colored restoration for cavities.',
        'The decayed part of the tooth is removed and the space is filled with a tooth-colored material that blends in with your natural teeth.',
    ],
    'Tooth Extraction' => [
        'Safe removal of compromised teeth.',
        'Removal of a tooth that is badly damaged, decayed or loose. The area is numbed first, and you get aftercare instructions.',
    ],
    'Removal of Impacted Molar' => [
        'Surgical removal of impacted wisdom teeth.',
        'A minor surgery to remove a wisdom tooth that is stuck under the gum or bone. The area is numbed, and you get aftercare instructions.',
    ],
    'Complete Dentures' => [
        'Full set of removable artificial teeth.',
        'A removable set of artificial teeth, made to fit your mouth, that replaces all the teeth in your upper or lower jaw.',
    ],
    'Partial Dentures' => [
        'Removable partial artificial teeth.',
        'Removable artificial teeth that fill the gaps where some teeth are missing, held in place by your remaining teeth.',
    ],
    'Dental Crowns' => [
        'Custom-fitted caps for damaged teeth.',
        'A custom-made cap placed over a damaged or weakened tooth to restore its shape, strength and appearance.',
    ],
    'Orthodontic Treatment' => [
        'Braces and alignment correction.',
        'Braces that gradually move your teeth into better alignment, with regular visits to check and adjust them.',
    ],
];

$update = $pdo->prepare('UPDATE services SET description = ? WHERE service_name = ? AND description = ?');
$changed = 0;
foreach ($drafts as $name => [$original, $draft]) {
    if (!$apply) {
        $check = $pdo->prepare('SELECT COUNT(*) FROM services WHERE service_name = ? AND description = ?');
        $check->execute([$name, $original]);
        echo ((int)$check->fetchColumn() > 0 ? 'would ' : 'skip  ') . "$name\n        $draft\n";
        continue;
    }
    $update->execute([$draft, $name, $original]);
    $changed += $update->rowCount();
    echo ($update->rowCount() ? 'saved ' : 'skip  ') . "$name\n";
}
echo $apply ? "Done: $changed description(s) updated.\n" : "Preview only. Re-run with --apply to save these descriptions.\n";
