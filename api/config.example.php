<?php
// Copy this file to config.php (same folder) and fill in your database details.
// config.php is listed in .gitignore: never commit it.
return [
    'dsn'     => 'mysql:host=127.0.0.1;port=3306;dbname=setbook;charset=utf8mb4',
    'db_user' => 'setbook',
    'db_pass' => 'change-me',

    // Sign-in rate limits (failed attempts within the window)
    'login_max_per_email' => 5,
    'login_max_per_ip'    => 30,
    'login_window_min'    => 15,
    'register_max_per_ip' => 10,  // per hour

    // Set to true if the site is only ever served over HTTPS (adds the Secure flag to the session cookie
    // even when a proxy hides HTTPS from PHP).
    'force_secure_cookie' => false,
];
