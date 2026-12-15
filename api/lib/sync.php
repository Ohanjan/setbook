<?php
declare(strict_types=1);
defined('SETBOOK') or exit;

const EX_ID_RE = '/^[A-Za-z0-9_-]{1,100}$/';
const GROUPS = ['Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Forearms', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Core', 'Full body', 'Cardio', 'Other'];
const EQUIP = ['Barbell', 'Dumbbell', 'Cable', 'Machine', 'Smith machine', 'Kettlebell', 'Band', 'Bodyweight', 'Other'];
const MAX_OPS = 500;
const MT_MAX = 4102444800000; // year 2100, in ms

function e1rm(float $w, int $r): float
{
    return $r <= 0 ? 0.0 : ($r === 1 ? $w : $w * (1 + $r / 30));
}

/**
 * Push the client's queued changes, then return everything that changed since its cursor.
 * Body: { since: int, ops: [{k: 's'|'c'|'p'|'u', id, d, mt}] }
 *   d is the item (or null to delete it). For k = 'u', d is the unit.
 */
function h_sync(): array
{
    $b = read_post();
    $uid = require_user();
    $since = int_in($b['since'] ?? 0, 0, PHP_INT_MAX, 'Sync cursor');
    $ops = $b['ops'] ?? [];
    if (!is_array($ops) || count($ops) > MAX_OPS) fail(422, 'invalid', 'Too many changes in one request.');

    $pdo = db();
    $applied = 0;
    $pdo->beginTransaction();
    try {
        foreach ($ops as $i => $op) {
            if (!is_array($op)) fail(422, 'invalid', "Change $i is not valid.");
            $mt = int_in($op['mt'] ?? null, 0, MT_MAX, 'Change time');
            $d = $op['d'] ?? null;
            switch ($op['k'] ?? '') {
                case 's': $applied += apply_session($uid, id_in($op['id'] ?? null, 'Session id'), $d, $mt); break;
                case 'c': $applied += apply_custom($uid, id_in($op['id'] ?? null, 'Exercise id', '/^u-[A-Za-z0-9_-]{1,38}$/'), $d, $mt); break;
                case 'p': $applied += apply_pref($uid, id_in($op['id'] ?? null, 'Exercise id', EX_ID_RE), $d, $mt); break;
                case 'u': $applied += apply_unit($uid, $d, $mt); break;
                case 'plan': $applied += apply_plan($uid, $d, $mt); break;
                default: fail(422, 'invalid', "Change $i has an unknown type.");
            }
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }

    $rev = (int)q('SELECT rev FROM users WHERE id = ?', [$uid])->fetchColumn();
    $sessions = [];
    foreach (q('SELECT cid, ex, ex_name, date, sets, rir, note, t, deleted FROM sessions WHERE user_id = ? AND rev > ? ORDER BY rev', [$uid, $since]) as $r) {
        $sessions[] = $r['deleted']
            ? ['id' => $r['cid'], 'deleted' => true]
            : ['id' => $r['cid'], 'ex' => $r['ex'], 'exName' => $r['ex_name'], 'date' => $r['date'], 'sets' => json_decode($r['sets'], true),
               'rir' => $r['rir'] === null ? null : (int)$r['rir'], 'note' => $r['note'], 't' => (int)$r['t']];
    }
    $custom = [];
    foreach (q('SELECT cid, name, grp, equip, kind, deleted FROM custom_exercises WHERE user_id = ? AND rev > ? ORDER BY rev', [$uid, $since]) as $r) {
        $custom[] = $r['deleted']
            ? ['id' => $r['cid'], 'deleted' => true]
            : ['id' => $r['cid'], 'name' => $r['name'], 'group' => $r['grp'], 'equip' => $r['equip'], 'kind' => $r['kind']];
    }
    $prefs = [];
    foreach (q('SELECT ex, lo, hi, inc, inc_unit, deleted FROM exercise_prefs WHERE user_id = ? AND rev > ? ORDER BY rev', [$uid, $since]) as $r) {
        $prefs[] = $r['deleted']
            ? ['id' => $r['ex'], 'deleted' => true]
            : ['id' => $r['ex'], 'lo' => (int)$r['lo'], 'hi' => (int)$r['hi'], 'inc' => (float)$r['inc'], 'incUnit' => $r['inc_unit']];
    }
    $u = q('SELECT unit, plan, plan_rev FROM users WHERE id = ?', [$uid])->fetch();
    $out = ['rev' => $rev, 'applied' => $applied, 'unit' => $u['unit'], 'sessions' => $sessions, 'custom' => $custom, 'prefs' => $prefs];
    if ((int)$u['plan_rev'] > $since) $out['plan'] = $u['plan'] === null ? null : json_decode($u['plan'], true);
    return $out;
}

/** Last write wins: returns the stored mt if the row exists, false if not. Locks the row. */
function stored_mt(string $table, string $keyCol, int $uid, string $key)
{
    // $table and $keyCol are constants chosen by the caller, never user input.
    $v = q("SELECT mt FROM $table WHERE user_id = ? AND $keyCol = ? FOR UPDATE", [$uid, $key])->fetchColumn();
    return $v === false ? false : (int)$v;
}

function apply_session(int $uid, string $cid, $d, int $mt): int
{
    $old = stored_mt('sessions', 'cid', $uid, $cid);
    if ($old !== false && $old > $mt) return 0;

    if ($d === null) {
        if ($old === false) return 0; // never reached the server, nothing to delete
        q('UPDATE sessions SET deleted = 1, sets = ?, note = ?, mt = ?, rev = ? WHERE user_id = ? AND cid = ?',
            ['[]', '', $mt, bump_rev($uid), $uid, $cid]);
        return 1;
    }
    if (!is_array($d)) fail(422, 'invalid', 'A session is not valid.');

    $ex = id_in($d['ex'] ?? null, 'Exercise id', EX_ID_RE);
    $exName = str_in($d, 'exName', 0, 120, 'Exercise name');
    $date = $d['date'] ?? '';
    $dt = is_string($date) ? DateTime::createFromFormat('!Y-m-d', $date) : false;
    if (!$dt || $dt->format('Y-m-d') !== $date || $date < '1970-01-01' || $date > date('Y-m-d', time() + 2 * 86400)) {
        fail(422, 'invalid', 'A session date is not valid.');
    }
    $setsIn = $d['sets'] ?? null;
    if (!is_array($setsIn) || count($setsIn) < 1 || count($setsIn) > 40) fail(422, 'invalid', 'A session needs 1 to 40 sets.');
    $sets = [];
    $top = 0.0;
    $best = 0.0;
    foreach (array_values($setsIn) as $s) {
        if (!is_array($s)) fail(422, 'invalid', 'A set is not valid.');
        $w = round(num_in($s['w'] ?? null, 0, 1500, 'Weight'), 4);
        $r = int_in($s['r'] ?? null, 1, 200, 'Reps');
        $sets[] = ['w' => $w, 'r' => $r];
        $top = max($top, $w);
        $best = max($best, e1rm($w, $r));
    }
    $rir = $d['rir'] ?? null;
    $rir = $rir === null ? null : int_in($rir, 0, 10, 'Reps in reserve');
    $note = $d['note'] ?? '';
    if (!is_string($note) || mb_strlen($note = trim($note)) > 1000) fail(422, 'invalid', 'A note can be at most 1000 characters.');
    $t = int_in($d['t'] ?? null, 0, MT_MAX, 'Session time');

    q('INSERT INTO sessions (user_id, cid, ex, ex_name, date, sets, rir, note, t, top_kg, best_e1rm, deleted, mt, rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE ex = VALUES(ex), ex_name = VALUES(ex_name), date = VALUES(date), sets = VALUES(sets), rir = VALUES(rir),
         note = VALUES(note), t = VALUES(t), top_kg = VALUES(top_kg), best_e1rm = VALUES(best_e1rm), deleted = 0, mt = VALUES(mt), rev = VALUES(rev)',
        [$uid, $cid, $ex, $exName, $date, json_encode($sets), $rir, $note, $t, round($top, 2), round($best, 2), $mt, bump_rev($uid)]);
    return 1;
}

function apply_custom(int $uid, string $cid, $d, int $mt): int
{
    $old = stored_mt('custom_exercises', 'cid', $uid, $cid);
    if ($old !== false && $old > $mt) return 0;
    if ($d === null) {
        if ($old === false) return 0;
        q('UPDATE custom_exercises SET deleted = 1, mt = ?, rev = ? WHERE user_id = ? AND cid = ?', [$mt, bump_rev($uid), $uid, $cid]);
        return 1;
    }
    if (!is_array($d)) fail(422, 'invalid', 'A custom exercise is not valid.');
    $name = str_in($d, 'name', 1, 80, 'Exercise name');
    $group = $d['group'] ?? '';
    $equip = $d['equip'] ?? '';
    $kind = $d['kind'] ?? '';
    if (!in_array($group, GROUPS, true) || !in_array($equip, EQUIP, true) || !in_array($kind, ['c', 'i', 'b'], true)) {
        fail(422, 'invalid', 'A custom exercise has an unknown muscle group, equipment or type.');
    }
    q('INSERT INTO custom_exercises (user_id, cid, name, grp, equip, kind, deleted, mt, rev) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), grp = VALUES(grp), equip = VALUES(equip), kind = VALUES(kind), deleted = 0, mt = VALUES(mt), rev = VALUES(rev)',
        [$uid, $cid, $name, $group, $equip, $kind, $mt, bump_rev($uid)]);
    return 1;
}

function apply_pref(int $uid, string $ex, $d, int $mt): int
{
    $old = stored_mt('exercise_prefs', 'ex', $uid, $ex);
    if ($old !== false && $old > $mt) return 0;
    if ($d === null) {
        if ($old === false) return 0;
        q('UPDATE exercise_prefs SET deleted = 1, mt = ?, rev = ? WHERE user_id = ? AND ex = ?', [$mt, bump_rev($uid), $uid, $ex]);
        return 1;
    }
    if (!is_array($d)) fail(422, 'invalid', 'Exercise settings are not valid.');
    $lo = int_in($d['lo'] ?? null, 1, 100, 'Rep range');
    $hi = int_in($d['hi'] ?? null, $lo, 100, 'Rep range');
    $inc = round(num_in($d['inc'] ?? null, 0.01, 50, 'Weight step'), 2);
    $incUnit = ($d['incUnit'] ?? 'kg') === 'lb' ? 'lb' : 'kg';
    q('INSERT INTO exercise_prefs (user_id, ex, lo, hi, inc, inc_unit, deleted, mt, rev) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE lo = VALUES(lo), hi = VALUES(hi), inc = VALUES(inc), inc_unit = VALUES(inc_unit), deleted = 0, mt = VALUES(mt), rev = VALUES(rev)',
        [$uid, $ex, $lo, $hi, $inc, $incUnit, $mt, bump_rev($uid)]);
    return 1;
}

function apply_unit(int $uid, $d, int $mt): int
{
    if ($d !== 'kg' && $d !== 'lb') fail(422, 'invalid', 'Unit should be kg or lb.');
    $st = q('UPDATE users SET unit = ?, unit_mt = ? WHERE id = ? AND unit_mt <= ?', [$d, $mt, $uid, $mt]);
    return $st->rowCount() > 0 ? 1 : 0;
}

/** The training plan: up to 7 days of up to 20 exercises, each with weekly working sets for that day. */
function apply_plan(int $uid, $d, int $mt): int
{
    $old = (int)q('SELECT plan_mt FROM users WHERE id = ? FOR UPDATE', [$uid])->fetchColumn();
    if ($old > $mt) return 0;
    $plan = null;
    if ($d !== null) {
        if (!is_array($d) || !is_array($d['days'] ?? null) || count($d['days']) > 7) fail(422, 'invalid', 'A plan can have up to 7 days.');
        $days = [];
        foreach (array_values($d['days']) as $day) {
            if (!is_array($day) || !is_array($day['items'] ?? null) || count($day['items']) > 20) fail(422, 'invalid', 'A plan day can have up to 20 exercises.');
            $items = [];
            foreach (array_values($day['items']) as $it) {
                if (!is_array($it)) fail(422, 'invalid', 'A plan exercise is not valid.');
                $items[] = [
                    'ex'   => id_in($it['ex'] ?? null, 'Exercise id', EX_ID_RE),
                    'name' => str_in($it, 'name', 0, 120, 'Exercise name'),
                    'sets' => int_in($it['sets'] ?? null, 1, 10, 'Sets'),
                ];
            }
            $days[] = [
                'id'    => id_in($day['id'] ?? null, 'Day id'),
                'name'  => str_in($day, 'name', 1, 30, 'Day name'),
                'items' => $items,
            ];
        }
        $plan = json_encode(['days' => $days], JSON_UNESCAPED_UNICODE);
    }
    $rev = bump_rev($uid);
    q('UPDATE users SET plan = ?, plan_mt = ?, plan_rev = ? WHERE id = ?', [$plan, $mt, $rev, $uid]);
    return 1;
}
