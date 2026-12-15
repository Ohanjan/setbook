<?php
// Setbook JSON API. One entry point: api/index.php?a=<action>
declare(strict_types=1);
define('SETBOOK', true);

require __DIR__ . '/lib/core.php';
require __DIR__ . '/lib/auth.php';
require __DIR__ . '/lib/sync.php';
require __DIR__ . '/lib/social.php';

const ROUTES = [
    'me'          => 'h_me',
    'register'    => 'h_register',
    'login'       => 'h_login',
    'logout'      => 'h_logout',
    'profile'     => 'h_profile',
    'sync'        => 'h_sync',
    'people'      => 'h_people',
    'follow'      => 'h_follow',
    'unfollow'    => 'h_unfollow',
    'feed'        => 'h_feed',
    'gyms'        => 'h_gyms',
    'gym_create'  => 'h_gym_create',
    'gym_join'    => 'h_gym_join',
    'gym_leave'   => 'h_gym_leave',
    'leaderboard' => 'h_leaderboard',
];

try {
    $action = $_GET['a'] ?? '';
    if (!is_string($action) || !isset(ROUTES[$action])) fail(404, 'not_found', 'Unknown action.');
    cfg(); // fail early with a clear message if config.php is missing
    start_session();
    $fn = ROUTES[$action];
    $result = $fn();
    session_write_close();
    send_json(['ok' => true] + $result);
} catch (ApiError $e) {
    send_json(['ok' => false, 'error' => $e->codeName, 'message' => $e->getMessage()], $e->status);
} catch (Throwable $e) {
    error_log('setbook api: ' . $e);
    send_json(['ok' => false, 'error' => 'server', 'message' => 'Something went wrong on the server.'], 500);
}
