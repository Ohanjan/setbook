<?php
declare(strict_types=1);
defined('SETBOOK') or exit;

function my_gym(int $uid): ?int
{
    $g = q('SELECT gym_id FROM users WHERE id = ?', [$uid])->fetchColumn();
    return $g ? (int)$g : null;
}

function person_out(array $r, int $me): array
{
    return [
        'username'    => $r['username'],
        'displayName' => $r['display_name'],
        'share'       => (bool)$r['share'],
        'gym'         => ($r['share'] || (int)$r['id'] === $me) ? ($r['gym_name'] ?? null) : null,
        'following'   => (bool)($r['following'] ?? false),
        'isMe'        => (int)$r['id'] === $me,
    ];
}

// ---------- people ----------

function h_people(): array
{
    require_get();
    $me = require_user();
    $q = trim((string)($_GET['q'] ?? ''));
    $sql = 'SELECT u.id, u.username, u.display_name, u.share, g.name AS gym_name,
                   (f.follower_id IS NOT NULL) AS following
            FROM users u
            LEFT JOIN gyms g ON g.id = u.gym_id
            LEFT JOIN follows f ON f.follower_id = ? AND f.followee_id = u.id';
    if ($q === '') {
        // No search: the people you follow
        $rows = q($sql . ' WHERE f.follower_id IS NOT NULL ORDER BY u.username LIMIT 200', [$me])->fetchAll();
    } else {
        if (mb_strlen($q) > 40) fail(422, 'invalid', 'Search is too long.');
        $like = like_prefix(ltrim($q, '@'));
        $rows = q($sql . ' WHERE u.username LIKE ? OR u.display_name LIKE ? ORDER BY u.username LIMIT 30', [$me, $like, $like])->fetchAll();
    }
    $followers = (int)q('SELECT COUNT(*) FROM follows WHERE followee_id = ?', [$me])->fetchColumn();
    return ['people' => array_map(function ($r) use ($me) { return person_out($r, $me); }, $rows), 'followers' => $followers];
}

function target_user(array $b, int $me): int
{
    $username = $b['username'] ?? '';
    if (!is_string($username) || !preg_match(USERNAME_RE, $username)) fail(422, 'invalid', 'Unknown user.');
    $id = q('SELECT id FROM users WHERE username = ?', [$username])->fetchColumn();
    if (!$id) fail(404, 'not_found', 'That user no longer exists.');
    if ((int)$id === $me) fail(422, 'invalid', "You can't follow yourself.");
    return (int)$id;
}

function h_follow(): array
{
    $b = read_post();
    $me = require_user();
    q('INSERT IGNORE INTO follows (follower_id, followee_id) VALUES (?, ?)', [$me, target_user($b, $me)]);
    return ['following' => true];
}

function h_unfollow(): array
{
    $b = read_post();
    $me = require_user();
    q('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?', [$me, target_user($b, $me)]);
    return ['following' => false];
}

// ---------- feed ----------

/** Sessions from you, people you follow and your gym. Notes are never selected here. */
function h_feed(): array
{
    require_get();
    $me = require_user();
    $gym = my_gym($me) ?? 0;
    $params = [$me, $me, $gym];
    $cursor = '';
    $before = (string)($_GET['before'] ?? '');
    if ($before !== '') {
        if (!preg_match('/^(\d{4}-\d{2}-\d{2})\|(\d{1,15})$/', $before, $m)) fail(422, 'invalid', 'Bad page cursor.');
        $cursor = ' AND (s.date < ? OR (s.date = ? AND s.t < ?))';
        array_push($params, $m[1], $m[1], (int)$m[2]);
    }
    $rows = q("SELECT s.cid, s.ex, s.ex_name, s.date, s.sets, s.rir, s.t, s.top_kg, s.best_e1rm,
                      u.id AS uid, u.username, u.display_name,
                      (SELECT MAX(p.best_e1rm) FROM sessions p
                        WHERE p.user_id = s.user_id AND p.ex = s.ex AND p.deleted = 0 AND p.top_kg > 0
                          AND (p.date < s.date OR (p.date = s.date AND p.t < s.t))) AS prev_best
               FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.deleted = 0
                 AND (s.user_id = ?
                      OR (u.share = 1 AND (
                            s.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?)
                            OR (u.gym_id IS NOT NULL AND u.gym_id = ?))))
                 $cursor
               ORDER BY s.date DESC, s.t DESC
               LIMIT 30", $params)->fetchAll();

    $items = [];
    foreach ($rows as $r) {
        $best = (float)$r['best_e1rm'];
        $prev = $r['prev_best'] === null ? null : (float)$r['prev_best'];
        $items[] = [
            'id'          => $r['cid'],
            'username'    => $r['username'],
            'displayName' => $r['display_name'],
            'isMe'        => (int)$r['uid'] === $me,
            'ex'          => $r['ex'],
            'exName'      => $r['ex_name'],
            'date'        => $r['date'],
            't'           => (int)$r['t'],
            'sets'        => json_decode($r['sets'], true),
            'rir'         => $r['rir'] === null ? null : (int)$r['rir'],
            'e1rm'        => $best,
            'pr'          => (float)$r['top_kg'] > 0 && $prev !== null && $best > $prev + 0.005,
        ];
    }
    $last = end($rows);
    return ['items' => $items, 'next' => count($rows) === 30 && $last ? $last['date'] . '|' . $last['t'] : null];
}

// ---------- gyms ----------

function h_gyms(): array
{
    require_get();
    require_user();
    $q = trim((string)($_GET['q'] ?? ''));
    if (mb_strlen($q) > 80) fail(422, 'invalid', 'Search is too long.');
    $sql = 'SELECT g.id, g.name, g.city, COUNT(u.id) AS members FROM gyms g LEFT JOIN users u ON u.gym_id = g.id';
    $params = [];
    if ($q !== '') {
        $sql .= ' WHERE g.name LIKE ? OR g.city LIKE ?';
        $like = '%' . addcslashes($q, '\\%_') . '%';
        $params = [$like, $like];
    }
    $sql .= ' GROUP BY g.id, g.name, g.city ORDER BY members DESC, g.name LIMIT 30';
    $gyms = array_map(function ($r) {
        return ['id' => (int)$r['id'], 'name' => $r['name'], 'city' => $r['city'], 'members' => (int)$r['members']];
    }, q($sql, $params)->fetchAll());
    return ['gyms' => $gyms];
}

function h_gym_create(): array
{
    $b = read_post();
    $me = require_user();
    $name = str_in($b, 'name', 2, 80, 'Gym name');
    $city = str_in($b, 'city', 0, 80, 'City');
    $existing = q('SELECT id FROM gyms WHERE name = ? AND city = ?', [$name, $city])->fetchColumn();
    if ($existing) {
        $id = (int)$existing; // same gym already listed: join it instead of making a duplicate
    } else {
        $n = (int)q('SELECT COUNT(*) FROM gyms WHERE created_by = ? AND created_at > NOW() - INTERVAL 1 DAY', [$me])->fetchColumn();
        if ($n >= 5) fail(429, 'rate_limited', 'You have added a lot of gyms today. Try again tomorrow.');
        q('INSERT INTO gyms (name, city, created_by) VALUES (?, ?, ?)', [$name, $city, $me]);
        $id = (int)db()->lastInsertId();
    }
    q('UPDATE users SET gym_id = ? WHERE id = ?', [$id, $me]);
    return ['user' => user_out($me)];
}

function h_gym_join(): array
{
    $b = read_post();
    $me = require_user();
    $id = int_in($b['id'] ?? null, 1, PHP_INT_MAX, 'Gym');
    if (!q('SELECT 1 FROM gyms WHERE id = ?', [$id])->fetchColumn()) fail(404, 'not_found', 'That gym no longer exists.');
    q('UPDATE users SET gym_id = ? WHERE id = ?', [$id, $me]);
    return ['user' => user_out($me)];
}

function h_gym_leave(): array
{
    read_post();
    $me = require_user();
    q('UPDATE users SET gym_id = NULL WHERE id = ?', [$me]);
    return ['user' => user_out($me)];
}

const BIG3 = ['c-barbell-back-squat', 'c-barbell-bench-press', 'c-conventional-deadlift'];

/**
 * Leaderboards. scope: 'all' (everyone who shares) or 'gym' (your gym).
 * board: an exercise id, 'big3' (squat + bench + deadlift) or 'sessions' (most sessions logged).
 * metric (exercises and big3): 'e1rm' (best estimated 1-rep max) or 'top' (heaviest weight lifted).
 * People who keep their training private are never listed, except to themselves.
 */
function h_leaderboard(): array
{
    require_get();
    $me = require_user();
    $scope = ($_GET['scope'] ?? 'all') === 'gym' ? 'gym' : 'all';
    $metric = ($_GET['metric'] ?? 'e1rm') === 'top' ? 'top' : 'e1rm';
    $days = ($_GET['window'] ?? '90') === 'all' ? 36500 : 90;
    $from = date('Y-m-d', time() - $days * 86400);
    $gym = my_gym($me);
    if ($scope === 'gym' && $gym === null) return ['scope' => 'gym', 'board' => '', 'exercises' => [], 'rows' => [], 'noGym' => true];

    // Who is on the board: a SQL fragment over alias u, plus its parameters (built here, never from input).
    $who = $scope === 'gym' ? 'u.gym_id = ? AND (u.share = 1 OR u.id = ?)' : '(u.share = 1 OR u.id = ?)';
    $whoP = $scope === 'gym' ? [$gym, $me] : [$me];
    $col = $metric === 'top' ? 'top_kg' : 'best_e1rm';

    $exercises = array_map(function ($r) {
        return ['id' => $r['ex'], 'name' => $r['name'], 'lifters' => (int)$r['lifters']];
    }, q("SELECT s.ex, MAX(s.ex_name) AS name, COUNT(DISTINCT s.user_id) AS lifters, COUNT(*) AS n
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE $who AND s.deleted = 0 AND s.top_kg > 0 AND s.date >= ? AND s.ex NOT LIKE 'u-%'
          GROUP BY s.ex ORDER BY lifters DESC, n DESC LIMIT 60", array_merge($whoP, [$from]))->fetchAll());

    $board = (string)($_GET['board'] ?? '');
    if ($board === '') $board = 'big3';
    $person = function ($r) use ($me) {
        return ['username' => $r['username'], 'displayName' => $r['display_name'], 'gym' => $r['gym_name'],
                'isMe' => (int)$r['id'] === $me, 'value' => (float)$r['value'], 'sessions' => (int)$r['n']];
    };

    if ($board === 'sessions') {
        $rows = q("SELECT u.id, u.username, u.display_name, g.name AS gym_name, COUNT(DISTINCT s.date) AS value, COUNT(*) AS n
                   FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN gyms g ON g.id = u.gym_id
                   WHERE $who AND s.deleted = 0 AND s.date >= ?
                   GROUP BY u.id, u.username, u.display_name, g.name ORDER BY value DESC, n DESC LIMIT 50",
            array_merge($whoP, [$from]))->fetchAll();
    } elseif ($board === 'big3') {
        // Best of each of the three lifts, summed. Only people who have logged all three are ranked.
        $rows = q("SELECT u.id, u.username, u.display_name, g.name AS gym_name, SUM(b.best) AS value, SUM(b.n) AS n
                   FROM (SELECT s.user_id, s.ex, MAX(s.$col) AS best, COUNT(*) AS n FROM sessions s
                         WHERE s.ex IN (?, ?, ?) AND s.deleted = 0 AND s.top_kg > 0 AND s.date >= ?
                         GROUP BY s.user_id, s.ex) b
                   JOIN users u ON u.id = b.user_id LEFT JOIN gyms g ON g.id = u.gym_id
                   WHERE $who
                   GROUP BY u.id, u.username, u.display_name, g.name HAVING COUNT(*) = 3
                   ORDER BY value DESC LIMIT 50", array_merge(BIG3, [$from], $whoP))->fetchAll();
    } else {
        id_in($board, 'Exercise', EX_ID_RE);
        $rows = q("SELECT u.id, u.username, u.display_name, g.name AS gym_name, MAX(s.$col) AS value, COUNT(*) AS n
                   FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN gyms g ON g.id = u.gym_id
                   WHERE $who AND s.ex = ? AND s.deleted = 0 AND s.top_kg > 0 AND s.date >= ?
                   GROUP BY u.id, u.username, u.display_name, g.name ORDER BY value DESC LIMIT 50",
            array_merge($whoP, [$board, $from]))->fetchAll();
    }
    return ['scope' => $scope, 'board' => $board, 'metric' => $metric, 'exercises' => $exercises, 'rows' => array_map($person, $rows)];
}
