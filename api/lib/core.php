<?php
declare(strict_types=1);
defined('SETBOOK') or exit;

final class ApiError extends Exception
{
    public int $status;
    public string $codeName;

    public function __construct(int $status, string $code, string $message)
    {
        parent::__construct($message);
        $this->status = $status;
        $this->codeName = $code;
    }
}

function fail(int $status, string $code, string $message): void
{
    throw new ApiError($status, $code, $message);
}

function send_json(array $data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: same-origin');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    echo json_encode(['app' => 'setbook'] + $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP);
}

function cfg(?string $key = null)
{
    static $c = null;
    if ($c === null) {
        $file = dirname(__DIR__) . '/config.php';
        if (!is_file($file)) {
            fail(503, 'not_configured', 'The server is not set up yet: copy api/config.example.php to api/config.php.');
        }
        $c = require $file;
    }
    return $key === null ? $c : ($c[$key] ?? null);
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        try {
            $pdo = new PDO((string)cfg('dsn'), (string)cfg('db_user'), (string)cfg('db_pass'), [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
                PDO::ATTR_STRINGIFY_FETCHES  => false,
            ]);
        } catch (PDOException $e) {
            error_log('setbook db connect: ' . $e->getMessage());
            fail(503, 'db_down', 'The database is not reachable right now.');
        }
    }
    return $pdo;
}

/** Run a prepared statement and return it. Every query in the API goes through here. */
function q(string $sql, array $params = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($params);
    return $st;
}

function client_ip(): string
{
    // REMOTE_ADDR only: forwarded headers can be forged by the client.
    return substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
}

function is_https(): bool
{
    if (cfg('force_secure_cookie')) return true;
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (int)($_SERVER['SERVER_PORT'] ?? 0) === 443;
}

function start_session(): void
{
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.use_trans_sid', '0');
    ini_set('session.gc_maxlifetime', (string)(86400 * 30));
    session_name('setbook_sid');
    session_set_cookie_params([
        'lifetime' => 86400 * 30,
        'path'     => '/',
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
    if (empty($_SESSION['csrf']) || !is_string($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
}

function csrf_token(): string
{
    return $_SESSION['csrf'];
}

/** Start a fresh session id and CSRF token (on sign-in, sign-up and sign-out). */
function rotate_session(): void
{
    session_regenerate_id(true);
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

/** For state-changing requests: POST, JSON body, valid CSRF header. Returns the decoded body. */
function read_post(): array
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'method', 'Use POST for this request.');
    $ct = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
    if (strpos($ct, 'application/json') !== 0) fail(415, 'content_type', 'Send JSON.');
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (!is_string($token) || $token === '' || !hash_equals(csrf_token(), $token)) {
        fail(403, 'csrf', 'Your session changed. Reload the page and try again.');
    }
    $raw = file_get_contents('php://input', false, null, 0, 2000000);
    $body = json_decode((string)$raw, true);
    if (!is_array($body)) fail(400, 'bad_json', 'The request body is not valid JSON.');
    return $body;
}

function require_get(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') fail(405, 'method', 'Use GET for this request.');
}

function current_user_id(): ?int
{
    $id = $_SESSION['uid'] ?? null;
    return is_int($id) ? $id : null;
}

function require_user(): int
{
    $id = current_user_id();
    if ($id === null) fail(401, 'auth', 'Sign in first.');
    return $id;
}

// ---------- input validation ----------

function str_in(array $b, string $key, int $min, int $max, string $label): string
{
    $v = $b[$key] ?? '';
    if (!is_string($v)) fail(422, 'invalid', "$label is not valid.");
    $v = trim(preg_replace('/\s+/u', ' ', $v) ?? '');
    $len = mb_strlen($v);
    if ($len < $min || $len > $max) {
        fail(422, 'invalid', $min > 0 ? "$label should be $min to $max characters." : "$label can be at most $max characters.");
    }
    return $v;
}

function int_in($v, int $min, int $max, string $label): int
{
    if (is_string($v) && preg_match('/^-?\d+$/', $v)) $v = (int)$v;
    if (is_float($v) && floor($v) === $v) $v = (int)$v;
    if (!is_int($v) || $v < $min || $v > $max) fail(422, 'invalid', "$label is out of range.");
    return $v;
}

function num_in($v, float $min, float $max, string $label): float
{
    if (!is_int($v) && !is_float($v)) fail(422, 'invalid', "$label should be a number.");
    $v = (float)$v;
    if (!is_finite($v) || $v < $min || $v > $max) fail(422, 'invalid', "$label is out of range.");
    return $v;
}

function id_in($v, string $label, string $pattern = '/^[A-Za-z0-9_-]{1,40}$/'): string
{
    if (!is_string($v) || !preg_match($pattern, $v)) fail(422, 'invalid', "$label is not valid.");
    return $v;
}

/** Escape a user string for use inside LIKE '...%'. */
function like_prefix(string $s): string
{
    return addcslashes($s, '\\%_') . '%';
}

function bump_rev(int $uid): int
{
    q('UPDATE users SET rev = LAST_INSERT_ID(rev + 1) WHERE id = ?', [$uid]);
    return (int)db()->lastInsertId();
}
