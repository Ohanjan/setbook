<?php
declare(strict_types=1);
defined('SETBOOK') or exit;

const USERNAME_RE = '/^[a-z0-9_]{3,20}$/';

function user_out(int $uid): ?array
{
    $u = q('SELECT u.id, u.email, u.username, u.display_name, u.unit, u.share, u.gym_id, g.name AS gym_name, g.city AS gym_city
            FROM users u LEFT JOIN gyms g ON g.id = u.gym_id WHERE u.id = ?', [$uid])->fetch();
    if (!$u) return null;
    return [
        'id'          => (int)$u['id'],
        'email'       => $u['email'],
        'username'    => $u['username'],
        'displayName' => $u['display_name'],
        'unit'        => $u['unit'],
        'share'       => (bool)$u['share'],
        'gym'         => $u['gym_id'] ? ['id' => (int)$u['gym_id'], 'name' => $u['gym_name'], 'city' => $u['gym_city']] : null,
    ];
}

function h_me(): array
{
    require_get();
    $uid = current_user_id();
    $user = null;
    if ($uid !== null) {
        $user = user_out($uid);
        if ($user === null) unset($_SESSION['uid']); // account no longer exists
    }
    return ['user' => $user, 'csrf' => csrf_token()];
}

function prune_attempts(): void
{
    if (random_int(1, 50) === 1) q('DELETE FROM auth_attempts WHERE at < NOW() - INTERVAL 1 DAY');
}

function record_attempt(string $kind, string $email, bool $ok): void
{
    q('INSERT INTO auth_attempts (kind, ip, email, ok) VALUES (?, ?, ?, ?)', [$kind, client_ip(), $email, $ok ? 1 : 0]);
}

function check_login_limit(string $email): void
{
    $win = (int)(cfg('login_window_min') ?? 15);
    $byEmail = (int)q('SELECT COUNT(*) FROM auth_attempts WHERE kind = ? AND email = ? AND ok = 0 AND at > NOW() - INTERVAL ? MINUTE',
        ['login', $email, $win])->fetchColumn();
    $byIp = (int)q('SELECT COUNT(*) FROM auth_attempts WHERE kind = ? AND ip = ? AND ok = 0 AND at > NOW() - INTERVAL ? MINUTE',
        ['login', client_ip(), $win])->fetchColumn();
    if ($byEmail >= (int)(cfg('login_max_per_email') ?? 5) || $byIp >= (int)(cfg('login_max_per_ip') ?? 30)) {
        fail(429, 'rate_limited', "Too many failed sign-ins. Wait $win minutes and try again.");
    }
}

function clean_email(array $b): string
{
    $email = strtolower(str_in($b, 'email', 3, 190, 'Email'));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(422, 'invalid', 'Enter a valid email address.');
    return $email;
}

function password_in(array $b): string
{
    $p = $b['password'] ?? '';
    if (!is_string($p)) fail(422, 'invalid', 'Password is not valid.');
    $len = strlen($p);
    if ($len < 8) fail(422, 'invalid', 'Use at least 8 characters for the password.');
    if ($len > 200) fail(422, 'invalid', 'That password is too long.');
    return $p;
}

function h_register(): array
{
    $b = read_post();
    prune_attempts();
    $n = (int)q('SELECT COUNT(*) FROM auth_attempts WHERE kind = ? AND ip = ? AND at > NOW() - INTERVAL 1 HOUR',
        ['register', client_ip()])->fetchColumn();
    if ($n >= (int)(cfg('register_max_per_ip') ?? 10)) fail(429, 'rate_limited', 'Too many new accounts from this network. Try again in an hour.');

    $email = clean_email($b);
    $username = strtolower(str_in($b, 'username', 3, 20, 'Username'));
    if (!preg_match(USERNAME_RE, $username)) fail(422, 'invalid', 'Usernames use 3 to 20 lowercase letters, numbers or underscores.');
    $display = str_in($b, 'displayName', 0, 60, 'Name');
    if ($display === '') $display = $username;
    $password = password_in($b);
    $unit = ($b['unit'] ?? 'kg') === 'lb' ? 'lb' : 'kg';

    record_attempt('register', $email, true);
    if (q('SELECT 1 FROM users WHERE email = ?', [$email])->fetchColumn()) fail(409, 'email_taken', 'An account with that email already exists. Sign in instead.');
    if (q('SELECT 1 FROM users WHERE username = ?', [$username])->fetchColumn()) fail(409, 'username_taken', 'That username is taken.');

    try {
        q('INSERT INTO users (email, pass_hash, username, display_name, unit) VALUES (?, ?, ?, ?, ?)',
            [$email, password_hash($password, PASSWORD_DEFAULT), $username, $display, $unit]);
    } catch (PDOException $e) {
        if ($e->getCode() === '23000') fail(409, 'taken', 'That email or username was just taken. Try another.');
        throw $e;
    }
    $uid = (int)db()->lastInsertId();
    rotate_session();
    $_SESSION['uid'] = $uid;
    return ['user' => user_out($uid), 'csrf' => csrf_token(), 'created' => true];
}

function h_login(): array
{
    $b = read_post();
    prune_attempts();
    $email = clean_email($b);
    $password = $b['password'] ?? '';
    if (!is_string($password) || $password === '' || strlen($password) > 200) fail(422, 'invalid', 'Enter your password.');
    check_login_limit($email);

    $row = q('SELECT id, pass_hash FROM users WHERE email = ?', [$email])->fetch();
    // Verify against a throwaway hash when the email is unknown, so timing does not reveal which emails exist.
    $hash = $row ? $row['pass_hash'] : '$2y$10$VCGteeoFMIQS5uI85hO5Vu3TsroB1vWXinE6cMtdO/lDviyhFByo2';
    $ok = password_verify($password, $hash) && $row;
    record_attempt('login', $email, (bool)$ok);
    if (!$ok) fail(401, 'bad_credentials', 'Email or password is wrong.');

    $uid = (int)$row['id'];
    if (password_needs_rehash($row['pass_hash'], PASSWORD_DEFAULT)) {
        q('UPDATE users SET pass_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), $uid]);
    }
    q('DELETE FROM auth_attempts WHERE kind = ? AND email = ? AND ok = 0', ['login', $email]);
    rotate_session();
    $_SESSION['uid'] = $uid;
    return ['user' => user_out($uid), 'csrf' => csrf_token()];
}

function h_logout(): array
{
    read_post();
    $_SESSION = [];
    rotate_session();
    return ['user' => null, 'csrf' => csrf_token()];
}

function h_profile(): array
{
    $b = read_post();
    $uid = require_user();
    if (array_key_exists('displayName', $b)) {
        $display = str_in($b, 'displayName', 1, 60, 'Name');
        q('UPDATE users SET display_name = ? WHERE id = ?', [$display, $uid]);
    }
    if (array_key_exists('share', $b)) {
        if (!is_bool($b['share'])) fail(422, 'invalid', 'Sharing should be on or off.');
        q('UPDATE users SET share = ? WHERE id = ?', [$b['share'] ? 1 : 0, $uid]);
    }
    return ['user' => user_out($uid)];
}
