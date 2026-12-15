# Setbook

A training log that runs in the browser. Pick an exercise, log your sets, and it tells you what to lift next time.

## Use it

Open **https://ohanjan.github.io/setbook/** on your phone or computer. Nothing to install or run.

To put it on your home screen, where it opens full screen and works with no signal:

- **iPhone (Safari):** Share, then Add to Home Screen.
- **Android (Chrome):** menu, then Install app (or Add to Home screen).

Settings has the same instructions, and an Install button where the browser offers one.

Without an account your log is kept in that browser (`localStorage`, key `setbook.v1`). Create an account (Sign in, top right) to back it up, use it on more than one device, and join the community and leaderboards. Accounts are stored in Supabase, so they work on GitHub Pages too.

## Run it yourself

Serve the folder, for example

```
python -m http.server 5178 --directory gym-log
```

After changing `styles.css`, `app.js` or `data/`, change the `?v=` value on their links in `index.html`, so browsers fetch the new copies instead of mixing old and new files. After changing `sw.js`, change its `CACHE` name.

The app also opens straight from `index.html`, but then the offline cache and home-screen install are off, because browsers only allow them over http(s).

Accounts talk to the Supabase project named in `app.js` (`SB_URL`, `SB_KEY`) from any address, local or live. The key there is the project's publishable key, which is meant to be public: row-level security in the database decides what each user can read and change.

### Your own Supabase project

1. Create a project at supabase.com (the free plan is enough).
2. Run `supabase/schema.sql` once in its SQL editor.
3. Under **Authentication > Sign In / Providers > Email**, turn off **Confirm email**, unless you set up your own email sender (Authentication > Emails > SMTP Settings). The built-in sender only delivers to members of your Supabase team, so new users could never confirm.
4. Under **Authentication > URL Configuration**, set the Site URL to where the app is served.
5. Put the project URL and its publishable key (Project Settings > API Keys) into `SB_URL` and `SB_KEY` in `app.js`, and the URL into `connect-src` in the Content-Security-Policy in `index.html`. Never put a secret or `service_role` key in the app.

With Confirm email off, an account can be made with any email address, and password reset emails need your own email sender.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `manifest.webmanifest`, `sw.js`, `icons/`: home-screen install and the offline cache (`tools/make_icons.py` redraws the icons)
- `data/curated.js`: hand-picked exercises (classic, research-backed, trending), with cues and notes
- `data/library.js`: about 820 more exercises, generated from wger.de by `tools/build_library.py`
- `tools/wger_raw.json`: the raw wger dump the library is built from
- `supabase/schema.sql`: the database: tables, row-level security, validation, and the functions the app calls (sync, feed, people, gyms, leaderboard)

## Plan and guide

- **Plan** lays out a training week: start from a template (full body 3 days, upper/lower 4 days, push/pull/legs 6 days) or an empty day, then add exercises from the library and set the number of sets.
- The guide counts weekly sets per muscle (a secondary muscle counts as half a set) against a usual range for each, and suggests what to add where a muscle is short, what to drop where it is well over, muscles trained on only one day, push/pull and quad/hamstring balance, near-duplicate exercises on one day, and days over about 28 sets. Each suggestion can be added to a day in one click.
- Each plan row shows the exercise's rep range (the same one the next-session suggestion uses, changeable per exercise) and a rating for muscle growth. Tap the rating for a graph of its four parts: stretch (load at long muscle length, counted double), stability, how easily load can be added, and fatigue. The rating is worked out from equipment, type and name, so it's a rough guide, not a measurement. Exercise pages show the same graph. When you add your own exercise, you fill in the four bars yourself (or start from Setbook's guess and adjust it); you can change them later from the exercise page.
- With a plan, the Exercises page opens on today's day with the target for each exercise. The plan syncs with the account.

## Accounts and sync

- Signed in, each account has its own copy of the log in `localStorage` (`setbook.v1.u<id>`), so the app keeps working offline. Changes go into an outbox and are sent to the `sync` database function, which also returns everything changed since the last sync (a per-user revision counter). The newest change to an item wins.
- The first time someone signs in on a browser, the signed-out log there is copied into their account once. It is then marked as claimed, so a second account on the same browser starts empty.
- Notes are private: they live in their own table that only the owner can read. Sessions are visible to other signed-in users (feed, leaderboards) only while "Share my training" is on.

## Community

- **Feed**: your sessions, those of people you follow, and of members of your gym, newest first. A session is marked PR when its estimated 1RM beats that person's earlier best on the same exercise.
- **People**: search by username or name, follow and unfollow.
- **Leaderboards**: everyone, or only your gym. Rank by the squat + bench + deadlift total, by one exercise, or by training days; by estimated 1RM (Epley) or heaviest set, over 90 days or all time. People with sharing off are not listed.
- **Gym**: join or add a gym and see its leaderboard.

## Security

- Sign-in: Supabase Auth (passwords hashed with bcrypt, short-lived access tokens refreshed with a rotating refresh token). The app keeps the tokens in `localStorage`.
- Row-level security on every table. Writes always belong to the signed-in user: triggers set `user_id` from the token, and policies check it on read and update, so no request can change someone else's rows. Nothing is readable without signing in.
- Validation in the database: weights 0 to 1500 kg, 1 to 200 reps, 1 to 40 sets, dates up to two days ahead, lengths of names and notes, the plan's shape. Top weight and estimated 1RM are computed by the database, so leaderboards can't be fed made-up numbers through the API.
- Functions run with the caller's permissions (`security invoker`). The two exceptions are the trigger that creates a profile on sign-up and `username_available`, which only answers yes or no.
- New gyms are limited to 5 a day per account.
- Content-Security-Policy in `index.html` allows scripts only from the site itself and connections only to the site and the Supabase project; the app escapes every user string before display.

## How "next session" is worked out

Double progression, per exercise:

1. Each exercise has a rep range (compound 6–10, isolation 10–15, bodyweight 8–15) and a weight step (for example 2.5 kg on a barbell press, 5 kg on a squat). Both can be changed per exercise.
2. If every set at your top weight reached the top of the range, add one step (two steps if you logged 3+ reps left in the tank).
3. If all sets were inside the range, keep the weight and add a rep.
4. If some sets fell under the range, keep the weight. If that happens two sessions in a row, drop about 10%.
5. Bodyweight sets (weight 0) progress by reps until the top of the range, then suggest adding load.

## Licence note

Exercises in `data/library.js` come from [wger](https://wger.de) and are CC-BY-SA 4.0. Keep the attribution in the app if you publish it.
