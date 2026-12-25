<?php
/**
 * Settings template for shared hosting such as InfinityFree.
 *
 * 1. Copy this file and name the copy secrets.local.php. Keep the copy OUTSIDE
 *    the project folder on your computer: your local site has its own
 *    config/secrets.local.php, and that one must not be replaced.
 * 2. Fill in the copy, then upload it to htdocs/config/ on the host.
 * 3. Never commit or share the filled-in copy.
 */
return [
    // Turns on the live-site protections. Leave as it is.
    'app_env' => 'production',

    // Your real address, starting with https:// and with no slash at the end.
    'app_base_url' => 'https://YOUR-SITE.infinityfreeapp.com',

    // From the host's "MySQL Databases" page. The host is not "localhost".
    'db_host' => 'sqlXXX.infinityfree.com',
    'db_name' => 'if0_00000000_clinic',
    'db_user' => 'if0_00000000',
    'db_password' => 'YOUR-HOSTING-DATABASE-PASSWORD',

    // A NEW key for the live site. Make one on your computer with:
    //   C:\xampp\php\php.exe -r "echo bin2hex(random_bytes(32));"
    // Keep a copy somewhere safe. Without it, encrypted patient details can
    // never be read again.
    'current_key' => 'PASTE-64-CHARACTERS-HERE',
    'previous_key' => '',

    // Clinical and service images. InfinityFree gives PHP no folder outside
    // htdocs, so they go in htdocs/private-storage with web access blocked.
    // On a host that has one, use 'private_storage_path' => '/full/path' instead.
    'private_storage_in_web_folder' => true,

    // Email (needed for sign-up). Use a Gmail App Password, not your normal one.
    'smtp_host' => 'smtp.gmail.com',
    'smtp_port' => '587',
    'smtp_secure' => 'tls',
    'smtp_user' => 'YOUR-CLINIC-EMAIL@gmail.com',
    'smtp_pass' => 'YOUR-GMAIL-APP-PASSWORD',
    'smtp_from_name' => 'BR Dental Clinic',

    // Leave empty until you have a PayMongo account. The button stays hidden.
    'paymongo_secret_key' => '',
];
