# Setbook

A training log that runs in the browser. Pick an exercise, log your sets, and it tells you what to lift next time.

## Use it

Open **https://ohanjan.github.io/setbook/** on your phone or computer. Nothing to install or run.

To put it on your home screen, where it opens full screen and works with no signal:

- **iPhone (Safari):** Share, then Add to Home Screen.
- **Android (Chrome):** menu, then Install app (or Add to Home screen).

Settings has the same instructions, and an Install button where the browser offers one.

On that site your log is kept in the phone's browser (`localStorage`, key `setbook.v1`). Accounts, sync between devices and the community need the PHP server below; GitHub Pages can't run PHP, so there the Sign in button explains that.

## Run it yourself

**Static, for working on the app** (log, plan and guide, no accounts): serve the folder, for example

```
python -m http.server 5178 --directory gym-log
```

After changing `styles.css`, `app.js` or `data/`, change the `?v=` value on their links in `index.html`, so browsers fetch the new copies instead of mixing old and new files.

The app also opens straight from `index.html`, but then the offline cache and home-screen install are off, because browsers only allow them over http(s).

**With accounts and the community features** (PHP 8.0+ and MySQL 5.7+ / MariaDB 10.4+):

1. Create a database and a user, for example in phpMyAdmin or with
   `CREATE DATABASE setbook CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
2. Run `api/schema.sql` in that database. If you created the database from an earlier version, also run the files in `api/migrations/` in order.
3. Copy `api/config.example.php` to `api/config.php` and fill in the DSN, user and password. `config.php` is gitignored.
4. Serve the `gym-log` folder with PHP. Locally (XAMPP installs PHP at `C:\xampp\php\php.exe`):

   ```
   C:\xampp\php\php.exe -S 127.0.0.1:5178 -t gym-log
   ```

   On shared hosting, upload the folder; Apache reads `api/.htaccess`, which blocks `config.php`, `schema.sql` and `api/lib/`.

Serve over HTTPS in production so the session cookie gets the `Secure` flag.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `manifest.webmanifest`, `sw.js`, `icons/`: home-screen install and the offline cache (`tools/make_icons.py` redraws the icons)
- `data/curated.js`: hand-picked exercises (classic, research-backed, trending), with cues and notes
- `data/library.js`: about 820 more exercises, generated from wger.de by `tools/build_library.py`
- `tools/wger_raw.json`: the raw wger dump the library is built from
- `api/`: the PHP JSON API (`index.php?a=<action>`), `schema.sql`, and `config.example.php`

## Plan and guide

- **Plan** lays out a training week: start from a template (full body 3 days, upper/lower 4 days, push/pull/legs 6 days) or an empty day, then add exercises from the library and set the number of sets.
- The guide counts weekly sets per muscle (a secondary muscle counts as half a set) against a usual range for each, and suggests what to add where a muscle is short, what to drop where it is well over, muscles trained on only one day, push/pull and quad/hamstring balance, near-duplicate exercises on one day, and days over about 28 sets. Each suggestion can be added to a day in one click.
- Each plan row shows the exercise's rep range (the same one the next-session suggestion uses, changeable per exercise) and a rating for muscle growth. Tap the rating for a graph of its four parts: stretch (load at long muscle length, counted double), stability, how easily load can be added, and fatigue. The rating is worked out from equipment, type and name, so it's a rough guide, not a measurement. Exercise pages show the same graph.
- With a plan, the Exercises page opens on today's day with the target for each exercise. The plan syncs with the account.

## Accounts and sync

- Signed in, each account has its own copy of the log in `localStorage` (`setbook.v1.u<id>`), so the app keeps working offline. Changes go into an outbox and are sent to `api/index.php?a=sync`, which also returns everything changed since the last sync (a per-user revision counter). The newest change to an item wins.
- The first time someone signs in on a browser, the signed-out log there is copied into their account once. It is then marked as claimed, so a second account on the same browser starts empty.
- Notes are private: they are only returned to their owner. Sessions are visible to followers and gym members only while "Share my training" is on.

## Community

- **Feed**: your sessions, those of people you follow, and of members of your gym, newest first. A session is marked PR when its estimated 1RM beats that person's earlier best on the same exercise.
- **People**: search by username or name, follow and unfollow.
- **Leaderboards**: everyone, or only your gym. Rank by the squat + bench + deadlift total, by one exercise, or by training days; by estimated 1RM (Epley) or heaviest set, over 90 days or all time. People with sharing off are not listed.
- **Gym**: join or add a gym and see its leaderboard.

## Security

- Passwords: `password_hash` / `password_verify` (bcrypt by default), rehashed when PHP's default changes.
- Sessions: PHP sessions in an `httponly`, `SameSite=Lax` cookie (`Secure` over HTTPS), strict mode, new session id on sign-in and sign-out.
- CSRF: every POST needs the `X-CSRF-Token` header (compared with `hash_equals`) and a JSON body.
- SQL: PDO prepared statements only, with emulated prepares off.
- Ownership: every owned table is keyed by `(user_id, id)`, and `user_id` always comes from the server session, so no request can write another user's rows.
- Rate limits: failed sign-ins per email and per IP, sign-ups per IP, new gyms per user (see `config.php`).
- Output: the API returns JSON only (`nosniff`, no-store); the browser escapes every user string before display.


## How "next session" is worked out

Double progression, per exercise:

1. Each exercise has a rep range (compound 6–10, isolation 10–15, bodyweight 8–15) and a weight step (for example 2.5 kg on a barbell press, 5 kg on a squat). Both can be changed per exercise.
2. If every set at your top weight reached the top of the range, add one step (two steps if you logged 3+ reps left in the tank).
3. If all sets were inside the range, keep the weight and add a rep.
4. If some sets fell under the range, keep the weight. If that happens two sessions in a row, drop about 10%.
5. Bodyweight sets (weight 0) progress by reps until the top of the range, then suggest adding load.

## Licence note

Exercises in `data/library.js` come from [wger](https://wger.de) and are CC-BY-SA 4.0. Keep the attribution in the app if you publish it.
