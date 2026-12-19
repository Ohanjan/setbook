-- Setbook on Supabase: accounts, sync and the community.
-- Run once in a new project (SQL editor, or the Supabase MCP / CLI).
--
-- Security model
--   * Row-level security on every table. Owned rows can only be written by their owner; triggers force user_id = auth.uid().
--   * Validation and the leaderboard numbers (top weight, estimated 1RM) are computed here, so a client can't post fake lifts.
--   * Notes live in their own owner-only table, because RLS filters rows, not columns.
--   * Sessions and gym membership are readable by other signed-in users only while the owner has "Share my training" on.
--   * Every function is SECURITY INVOKER (RLS applies) except two: the sign-up trigger (private schema) and
--     username_available(), which only answers yes or no so the sign-up form can check a name before creating the account.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------- helpers ----------

create or replace function private.e1rm(w numeric, r integer) returns numeric
language sql immutable set search_path = '' as $$
  select case when r <= 0 then 0 when r = 1 then w else w * (1 + r / 30.0) end
$$;

create or replace function private.valid_id(v text) returns boolean
language sql immutable set search_path = '' as $$ select v ~ '^[A-Za-z0-9_-]{1,40}$' $$;

-- Rating a user gives their own exercise: four whole numbers 1-5, nothing else.
create or replace function private.valid_rate(r jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select r is null or (
    jsonb_typeof(r) = 'object'
    and (select count(*) from jsonb_object_keys(r)) = 4
    and not exists (
      select 1 from unnest(array['stretch', 'stability', 'progression', 'fatigue']) k
      where jsonb_typeof(r->k) is distinct from 'number' or (r->>k) not in ('1', '2', '3', '4', '5')
    )
  )
$$;

-- Plan: up to 7 days, each up to 20 exercises with 1-10 sets.
create or replace function private.valid_plan(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or (
    jsonb_typeof(p) = 'object' and jsonb_typeof(p->'days') = 'array' and jsonb_array_length(p->'days') <= 7
    and pg_column_size(p) < 40000
    and not exists (
      select 1 from jsonb_array_elements(p->'days') d
      where jsonb_typeof(d) <> 'object'
         or coalesce(d->>'id', '') !~ '^[A-Za-z0-9_-]{1,40}$'
         or char_length(coalesce(d->>'name', '')) not between 1 and 30
         or jsonb_typeof(d->'items') <> 'array' or jsonb_array_length(d->'items') > 20
         or exists (
           select 1 from jsonb_array_elements(d->'items') it
           where jsonb_typeof(it) <> 'object'
              or coalesce(it->>'ex', '') !~ '^[A-Za-z0-9_-]{1,100}$'
              or char_length(coalesce(it->>'name', '')) > 120
              or jsonb_typeof(it->'sets') <> 'number'
              or (it->>'sets')::numeric not in (1, 2, 3, 4, 5, 6, 7, 8, 9, 10)
         )
    )
  )
$$;

-- ---------- tables ----------

-- Public face of an account. Readable by every signed-in user.
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  share        boolean not null default true,
  created_at   timestamptz not null default now(),
  -- Consent record: which version of the terms and privacy policy was accepted, and when. Not editable by the user.
  terms_version     text,
  terms_accepted_at timestamptz
);

-- Private per-account settings and the sync counter. Owner only.
create table public.settings (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  unit     text not null default 'kg' check (unit in ('kg', 'lb')),
  unit_mt  bigint not null default 0,
  plan     jsonb check (private.valid_plan(plan)),
  plan_mt  bigint not null default 0,
  plan_rev bigint not null default 0,
  rev      bigint not null default 0
);

create table public.sessions (
  user_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  cid       text not null check (cid ~ '^[A-Za-z0-9_-]{1,40}$'),
  ex        text not null check (ex ~ '^[A-Za-z0-9_-]{1,100}$'),
  ex_name   text not null default '' check (char_length(ex_name) <= 120),
  date      date not null,
  sets      jsonb not null default '[]',
  rir       smallint check (rir between 0 and 10),
  t         bigint not null default 0 check (t between 0 and 4102444800000),
  top_kg    numeric(7, 2) not null default 0,
  best_e1rm numeric(7, 2) not null default 0,
  deleted   boolean not null default false,
  mt        bigint not null default 0 check (mt between 0 and 4102444800000),
  rev       bigint not null default 0,
  primary key (user_id, cid)
);
create index sessions_user_rev on public.sessions (user_id, rev);
create index sessions_board on public.sessions (ex, date) where not deleted;
create index sessions_feed on public.sessions (date desc, t desc) where not deleted;

-- Notes are private: a separate owner-only table, so sharing a session never shares its note.
create table public.session_notes (
  user_id uuid not null default auth.uid(),
  cid     text not null,
  note    text not null check (char_length(note) <= 1000),
  primary key (user_id, cid),
  foreign key (user_id, cid) references public.sessions (user_id, cid) on delete cascade
);

create table public.custom_exercises (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  cid     text not null check (cid ~ '^u-[A-Za-z0-9_-]{1,38}$'),
  name    text not null check (char_length(name) between 1 and 80),
  grp     text not null check (grp in ('Chest','Back','Shoulders','Biceps','Triceps','Forearms','Quads','Hamstrings','Glutes','Calves','Core','Full body','Cardio','Other')),
  equip   text not null check (equip in ('Barbell','Dumbbell','Cable','Machine','Smith machine','Kettlebell','Band','Bodyweight','Other')),
  kind    text not null check (kind in ('c', 'i', 'b')),
  rate    jsonb check (private.valid_rate(rate)),
  sec     text constraint custom_exercises_sec_check check (sec ~ '^[A-Za-z ,-]+$' and char_length(sec) <= 400),
  mm      text constraint custom_exercises_mm_check check (mm ~ '^[A-Za-z ,-]+$' and char_length(mm) <= 400),
  deleted boolean not null default false,
  mt      bigint not null default 0 check (mt between 0 and 4102444800000),
  rev     bigint not null default 0,
  primary key (user_id, cid)
);
create index custom_user_rev on public.custom_exercises (user_id, rev);

create table public.exercise_prefs (
  user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  ex       text not null check (ex ~ '^[A-Za-z0-9_-]{1,100}$'),
  lo       smallint not null default 6 check (lo between 1 and 100),
  hi       smallint not null default 10 check (hi between 1 and 100 and hi >= lo),
  inc      numeric(5, 2) not null default 2.5 check (inc between 0.01 and 50),
  inc_unit text not null default 'kg' check (inc_unit in ('kg', 'lb')),
  deleted  boolean not null default false,
  mt       bigint not null default 0 check (mt between 0 and 4102444800000),
  rev      bigint not null default 0,
  primary key (user_id, ex)
);
create index prefs_user_rev on public.exercise_prefs (user_id, rev);

create table public.gyms (
  id         bigint generated always as identity primary key,
  name       text not null check (char_length(name) between 2 and 80),
  city       text not null default '' check (char_length(city) <= 80),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (name, city)
);
create index gyms_created_by on public.gyms (created_by, created_at);

-- One gym per account. Visible to others only while the member shares their training.
create table public.gym_members (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  gym_id  bigint not null references public.gyms (id) on delete cascade
);
create index gym_members_gym on public.gym_members (gym_id);

create table public.follows (
  follower uuid not null default auth.uid() references auth.users (id) on delete cascade,
  followee uuid not null references auth.users (id) on delete cascade,
  primary key (follower, followee),
  check (follower <> followee)
);
create index follows_followee on public.follows (followee);

-- ---------- triggers ----------

-- New account: create its profile and settings from the sign-up form's username, name and unit.
-- SECURITY DEFINER because it writes rows for a user who has no session yet; lives in the private schema.
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  uname text := lower(coalesce(m->>'username', ''));
  dname text := btrim(regexp_replace(coalesce(m->>'display_name', ''), '\s+', ' ', 'g'));
  terms text := coalesce(m->>'terms', '');
begin
  if uname !~ '^[a-z0-9_]{3,20}$' then
    raise exception 'Usernames use 3 to 20 lowercase letters, numbers or underscores.' using errcode = '22023';
  end if;
  -- The sign-up form sends the version of the terms and privacy policy the person agreed to
  if terms !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Agree to the terms of use and privacy policy to create an account.' using errcode = '22023';
  end if;
  if dname = '' then dname := uname; end if;
  insert into public.profiles (id, username, display_name, terms_version, terms_accepted_at)
    values (new.id, uname, left(dname, 60), terms, now());
  insert into public.settings (user_id, unit) values (new.id, case when m->>'unit' = 'lb' then 'lb' else 'kg' end);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();
grant usage on schema private to supabase_auth_admin;
grant execute on function private.handle_new_user() to supabase_auth_admin;

-- Per-account sync counter. The settings row lock serializes one account's writes, so the cursor never skips a change.
create or replace function private.bump_rev(uid uuid) returns bigint
language sql security invoker set search_path = '' as $$
  update public.settings set rev = rev + 1 where user_id = uid returning rev
$$;

-- Owned rows: the owner is always the caller, the key never changes, and every write moves the sync cursor.
create or replace function private.owned_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare r bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then
    new.user_id := auth.uid();
  elsif new.user_id is distinct from old.user_id then
    raise exception 'Rows can''t change owner.' using errcode = '42501';
  end if;
  r := private.bump_rev(new.user_id);
  if r is null then raise exception 'Account settings are missing.' using errcode = '42501'; end if;
  new.rev := r;
  return new;
end $$;

-- Sessions: validate and normalize the sets, and compute the numbers the leaderboard trusts.
create or replace function private.session_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  s jsonb; w numeric; reps integer; clean jsonb := '[]'::jsonb; top numeric := 0; best numeric := 0;
begin
  if new.deleted then
    new.sets := '[]'::jsonb; new.top_kg := 0; new.best_e1rm := 0;
    return new;
  end if;
  if new.date < date '1970-01-01' or new.date > current_date + 2 then
    raise exception 'A session date is not valid.' using errcode = '22023';
  end if;
  if jsonb_typeof(new.sets) <> 'array' or jsonb_array_length(new.sets) not between 1 and 40 then
    raise exception 'A session needs 1 to 40 sets.' using errcode = '22023';
  end if;
  for s in select value from jsonb_array_elements(new.sets) loop
    if jsonb_typeof(s) <> 'object' or jsonb_typeof(s->'w') <> 'number' or jsonb_typeof(s->'r') <> 'number' then
      raise exception 'A set is not valid.' using errcode = '22023';
    end if;
    w := round((s->>'w')::numeric, 4);
    if (s->>'r')::numeric <> trunc((s->>'r')::numeric) then raise exception 'Reps should be whole numbers.' using errcode = '22023'; end if;
    reps := (s->>'r')::numeric::integer;
    if w < 0 or w > 1500 then raise exception 'Weight should be 0 to 1500 kg.' using errcode = '22023'; end if;
    if reps < 1 or reps > 200 then raise exception 'Reps should be 1 to 200.' using errcode = '22023'; end if;
    clean := clean || jsonb_build_array(jsonb_build_object('w', w, 'r', reps));
    top := greatest(top, w);
    best := greatest(best, private.e1rm(w, reps));
  end loop;
  new.sets := clean;
  new.top_kg := round(top, 2);
  new.best_e1rm := round(best, 2);
  return new;
end $$;

create trigger sessions_owner before insert or update on public.sessions for each row execute function private.owned_row();
create trigger sessions_check before insert or update on public.sessions for each row execute function private.session_row();
create trigger custom_owner before insert or update on public.custom_exercises for each row execute function private.owned_row();
create trigger prefs_owner before insert or update on public.exercise_prefs for each row execute function private.owned_row();

-- Deleting keeps only a marker so other devices learn about it; everything the person wrote is erased.
create or replace function private.scrub_deleted() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.deleted then
    if tg_table_name = 'sessions' then
      new.ex := 'deleted'; new.ex_name := ''; new.date := date '1970-01-01'; new.sets := '[]'::jsonb;
      new.rir := null; new.t := 0; new.top_kg := 0; new.best_e1rm := 0;
    elsif tg_table_name = 'custom_exercises' then
      new.name := 'Deleted'; new.rate := null; new.sec := null; new.mm := null;
    end if;
  end if;
  return new;
end $$;
create trigger sessions_scrub before insert or update on public.sessions for each row execute function private.scrub_deleted();
create trigger custom_scrub before insert or update on public.custom_exercises for each row execute function private.scrub_deleted();

create or replace function private.note_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then new.user_id := auth.uid();
  elsif new.user_id is distinct from old.user_id then raise exception 'Rows can''t change owner.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger notes_owner before insert or update on public.session_notes for each row execute function private.note_row();
create trigger members_owner before insert or update on public.gym_members for each row execute function private.note_row();

-- Follows and gyms: the actor is always the caller. New gyms are limited to 5 a day per account.
create or replace function private.follow_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  new.follower := auth.uid();
  return new;
end $$;
create trigger follows_owner before insert on public.follows for each row execute function private.follow_row();

create or replace function private.gym_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  new.created_by := auth.uid();
  new.name := btrim(regexp_replace(new.name, '\s+', ' ', 'g'));
  new.city := btrim(regexp_replace(coalesce(new.city, ''), '\s+', ' ', 'g'));
  if (select count(*) from public.gyms g where g.created_by = auth.uid() and g.created_at > now() - interval '1 day') >= 5 then
    raise exception 'You have added a lot of gyms today. Try again tomorrow.' using errcode = 'PT429';
  end if;
  return new;
end $$;
create trigger gyms_owner before insert on public.gyms for each row execute function private.gym_row();

-- Plan changes move the plan's own cursor.
create or replace function private.settings_row() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.user_id is distinct from old.user_id then raise exception 'Rows can''t change owner.' using errcode = '42501'; end if;
  if new.plan is distinct from old.plan or new.plan_mt <> old.plan_mt then
    new.rev := greatest(new.rev, old.rev) + 1;
    new.plan_rev := new.rev;
  end if;
  return new;
end $$;
create trigger settings_plan before update on public.settings for each row execute function private.settings_row();

-- ---------- row-level security ----------

alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.sessions enable row level security;
alter table public.session_notes enable row level security;
alter table public.custom_exercises enable row level security;
alter table public.exercise_prefs enable row level security;
alter table public.gyms enable row level security;
alter table public.gym_members enable row level security;
alter table public.follows enable row level security;

-- Is this account sharing its training? Used by policies; reads profiles, which every signed-in user may read.
create or replace function private.shares(uid uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select coalesce((select p.share from public.profiles p where p.id = uid), false)
$$;

create policy "profiles: signed-in users read" on public.profiles for select to authenticated using (true);
create policy "profiles: owner updates" on public.profiles for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "settings: owner reads" on public.settings for select to authenticated using ((select auth.uid()) = user_id);
create policy "settings: owner updates" on public.settings for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "sessions: owner or shared" on public.sessions for select to authenticated
  using ((select auth.uid()) = user_id or private.shares(user_id));
create policy "sessions: owner inserts" on public.sessions for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "sessions: owner updates" on public.sessions for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "notes: owner only" on public.session_notes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "custom: owner only" on public.custom_exercises for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "prefs: owner only" on public.exercise_prefs for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "gyms: signed-in users read" on public.gyms for select to authenticated using (true);
create policy "gyms: signed-in users add" on public.gyms for insert to authenticated with check ((select auth.uid()) = created_by);

create policy "members: own or shared" on public.gym_members for select to authenticated
  using ((select auth.uid()) = user_id or private.shares(user_id));
create policy "members: owner inserts" on public.gym_members for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "members: owner updates" on public.gym_members for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "members: owner deletes" on public.gym_members for delete to authenticated using ((select auth.uid()) = user_id);

create policy "follows: own" on public.follows for select to authenticated
  using ((select auth.uid()) = follower or (select auth.uid()) = followee);
create policy "follows: owner adds" on public.follows for insert to authenticated with check ((select auth.uid()) = follower);
create policy "follows: owner removes" on public.follows for delete to authenticated using ((select auth.uid()) = follower);

-- Table access for the Data API. Nothing is granted to anon: every table needs a signed-in user.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, share) on public.profiles to authenticated;
grant select, update (unit, unit_mt, plan, plan_mt, rev) on public.settings to authenticated;
grant select, insert, update on public.sessions to authenticated;
grant select, insert, update, delete on public.session_notes to authenticated;
grant select, insert, update on public.custom_exercises to authenticated;
grant select, insert, update on public.exercise_prefs to authenticated;
grant select, insert (name, city) on public.gyms to authenticated;
grant select, insert, update, delete on public.gym_members to authenticated;
grant select, insert, delete on public.follows to authenticated;
grant usage on schema private to authenticated;
grant execute on function private.e1rm(numeric, integer), private.valid_id(text), private.valid_plan(jsonb), private.valid_rate(jsonb), private.bump_rev(uuid),
  private.shares(uuid) to authenticated;

-- ---------- API functions (called as /rest/v1/rpc/<name>) ----------
-- All SECURITY INVOKER: they run as the signed-in user, so the policies above still decide what they can see and change.

create or replace function private.like_escape(s text) returns text
language sql immutable set search_path = '' as $$ select replace(replace(replace(s, '\', '\\'), '%', '\%'), '_', '\_') $$;
grant execute on function private.like_escape(text) to authenticated;

create or replace function private.my_gym() returns bigint
language sql stable security invoker set search_path = '' as $$
  select gm.gym_id from public.gym_members gm where gm.user_id = auth.uid()
$$;
grant execute on function private.my_gym() to authenticated;

-- The signed-in account (the client adds the email from its session).
create or replace function public.me() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'username', p.username, 'displayName', p.display_name, 'unit', st.unit, 'share', p.share,
    'gym', (select jsonb_build_object('id', g.id, 'name', g.name, 'city', g.city)
            from public.gym_members gm join public.gyms g on g.id = gm.gym_id where gm.user_id = p.id))
  from public.profiles p join public.settings st on st.user_id = p.id
  where p.id = auth.uid()
$$;

-- Push queued changes (last write wins on mt), then return everything changed since the cursor.
-- ops: [{k: 's'|'c'|'p'|'u'|'plan', id, d, mt}], d = null deletes.
create or replace function public.sync(since bigint default 0, ops jsonb default '[]') returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  uid uuid := auth.uid();
  op jsonb; k text; key text; d jsonb; m bigint; old_mt bigint; had boolean; applied integer := 0;
  st public.settings%rowtype; res jsonb;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  -- A session still owing its authenticator code must fail loudly, or plain UPDATEs below would match no rows and the device would drop its edits
  if not private.mfa_ok() then raise exception 'Enter your authenticator code first.' using errcode = '42501'; end if;
  since := greatest(coalesce(since, 0), 0);
  if ops is null or jsonb_typeof(ops) <> 'array' or jsonb_array_length(ops) > 500 then
    raise exception 'Too many changes in one request.' using errcode = '22023';
  end if;
  perform 1 from public.settings s where s.user_id = uid for update;
  if not found then raise exception 'Account settings are missing.' using errcode = '42501'; end if;

  for op in select value from jsonb_array_elements(ops) loop
    if jsonb_typeof(op) <> 'object' or jsonb_typeof(op->'mt') <> 'number' then
      raise exception 'A change is not valid.' using errcode = '22023';
    end if;
    k := op->>'k'; key := op->>'id'; d := op->'d';
    if d is not null and jsonb_typeof(d) = 'null' then d := null; end if;
    m := (op->>'mt')::numeric::bigint;
    if m < 0 or m > 4102444800000 then raise exception 'A change time is not valid.' using errcode = '22023'; end if;

    if k = 's' then
      select s.mt into old_mt from public.sessions s where s.user_id = uid and s.cid = key for update;
      had := found;
      if had and old_mt > m then continue; end if;
      if d is null then
        if had then
          update public.sessions s set deleted = true, mt = m where s.user_id = uid and s.cid = key;
          delete from public.session_notes n where n.user_id = uid and n.cid = key;
          applied := applied + 1;
        end if;
      else
        if jsonb_typeof(d) <> 'object' or coalesce(d->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'A session is not valid.' using errcode = '22023';
        end if;
        insert into public.sessions (cid, ex, ex_name, date, sets, rir, t, mt)
        values (key, d->>'ex', left(btrim(coalesce(d->>'exName', '')), 120), (d->>'date')::date, coalesce(d->'sets', '[]'::jsonb),
                (d->>'rir')::numeric::smallint, coalesce((d->>'t')::numeric::bigint, 0), m)
        on conflict (user_id, cid) do update set
          ex = excluded.ex, ex_name = excluded.ex_name, date = excluded.date, sets = excluded.sets, rir = excluded.rir,
          t = excluded.t, mt = excluded.mt, deleted = false;
        if btrim(coalesce(d->>'note', '')) = '' then
          delete from public.session_notes n where n.user_id = uid and n.cid = key;
        else
          insert into public.session_notes (cid, note) values (key, btrim(d->>'note'))
          on conflict (user_id, cid) do update set note = excluded.note;
        end if;
        applied := applied + 1;
      end if;

    elsif k = 'c' then
      select c.mt into old_mt from public.custom_exercises c where c.user_id = uid and c.cid = key for update;
      had := found;
      if had and old_mt > m then continue; end if;
      if d is null then
        if had then
          update public.custom_exercises c set deleted = true, mt = m where c.user_id = uid and c.cid = key;
          applied := applied + 1;
        end if;
      else
        insert into public.custom_exercises (cid, name, grp, equip, kind, rate, sec, mm, mt)
        values (key, btrim(regexp_replace(coalesce(d->>'name', ''), '\s+', ' ', 'g')), d->>'group', d->>'equip', d->>'kind',
                case when jsonb_typeof(d->'rate') = 'object' then d->'rate' end, nullif(btrim(coalesce(d->>'sec', '')), ''), nullif(btrim(coalesce(d->>'mm', '')), ''), m)
        on conflict (user_id, cid) do update set
          name = excluded.name, grp = excluded.grp, equip = excluded.equip, kind = excluded.kind, rate = excluded.rate, sec = excluded.sec, mm = excluded.mm,
          mt = excluded.mt, deleted = false;
        applied := applied + 1;
      end if;

    elsif k = 'p' then
      select p.mt into old_mt from public.exercise_prefs p where p.user_id = uid and p.ex = key for update;
      had := found;
      if had and old_mt > m then continue; end if;
      if d is null then
        if had then
          update public.exercise_prefs p set deleted = true, mt = m where p.user_id = uid and p.ex = key;
          applied := applied + 1;
        end if;
      else
        insert into public.exercise_prefs (ex, lo, hi, inc, inc_unit, mt)
        values (key, (d->>'lo')::numeric::smallint, (d->>'hi')::numeric::smallint, round((d->>'inc')::numeric, 2),
                case when d->>'incUnit' = 'lb' then 'lb' else 'kg' end, m)
        on conflict (user_id, ex) do update set
          lo = excluded.lo, hi = excluded.hi, inc = excluded.inc, inc_unit = excluded.inc_unit, mt = excluded.mt, deleted = false;
        applied := applied + 1;
      end if;

    elsif k = 'u' then
      if d is null or jsonb_typeof(d) <> 'string' or d #>> '{}' not in ('kg', 'lb') then
        raise exception 'Unit should be kg or lb.' using errcode = '22023';
      end if;
      update public.settings s set unit = d #>> '{}', unit_mt = m where s.user_id = uid and s.unit_mt <= m;
      if found then applied := applied + 1; end if;

    elsif k = 'plan' then
      update public.settings s set plan = d, plan_mt = m where s.user_id = uid and s.plan_mt <= m;
      if found then applied := applied + 1; end if;

    else
      raise exception 'A change has an unknown type.' using errcode = '22023';
    end if;
  end loop;

  select * into st from public.settings s where s.user_id = uid;
  res := jsonb_build_object(
    'rev', st.rev, 'applied', applied, 'unit', st.unit,
    'sessions', coalesce((
      select jsonb_agg(case when s.deleted then jsonb_build_object('id', s.cid, 'deleted', true)
        else jsonb_build_object('id', s.cid, 'ex', s.ex, 'exName', s.ex_name, 'date', to_char(s.date, 'YYYY-MM-DD'),
                                'sets', s.sets, 'rir', s.rir, 'note', coalesce(n.note, ''), 't', s.t) end order by s.rev)
      from public.sessions s left join public.session_notes n on n.user_id = s.user_id and n.cid = s.cid
      where s.user_id = uid and s.rev > since), '[]'::jsonb),
    'custom', coalesce((
      select jsonb_agg(case when c.deleted then jsonb_build_object('id', c.cid, 'deleted', true)
        else jsonb_strip_nulls(jsonb_build_object('id', c.cid, 'name', c.name, 'group', c.grp, 'equip', c.equip, 'kind', c.kind, 'rate', c.rate, 'sec', c.sec, 'mm', c.mm)) end order by c.rev)
      from public.custom_exercises c where c.user_id = uid and c.rev > since), '[]'::jsonb),
    'prefs', coalesce((
      select jsonb_agg(case when p.deleted then jsonb_build_object('id', p.ex, 'deleted', true)
        else jsonb_build_object('id', p.ex, 'lo', p.lo, 'hi', p.hi, 'inc', p.inc, 'incUnit', p.inc_unit) end order by p.rev)
      from public.exercise_prefs p where p.user_id = uid and p.rev > since), '[]'::jsonb));
  if st.plan_rev > since then res := res || jsonb_build_object('plan', st.plan); end if;
  return res;
end $$;

-- People search. No search: the people you follow.
create or replace function public.people(q text default '') returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare uid uuid := auth.uid(); qq text := ltrim(btrim(coalesce(q, '')), '@'); res jsonb;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if char_length(qq) > 40 then raise exception 'Search is too long.' using errcode = '22023'; end if;
  select coalesce(jsonb_agg(x.j order by x.username), '[]'::jsonb) into res from (
    select p.username, jsonb_build_object(
        'username', p.username, 'displayName', p.display_name, 'share', p.share,
        'gym', g.name, 'following', f.follower is not null, 'isMe', p.id = uid) as j
    from public.profiles p
    left join public.gym_members gm on gm.user_id = p.id
    left join public.gyms g on g.id = gm.gym_id
    left join public.follows f on f.follower = uid and f.followee = p.id
    where (qq = '' and f.follower is not null)
       or (qq <> '' and (p.username ilike private.like_escape(qq) || '%' or p.display_name ilike private.like_escape(qq) || '%'))
    order by p.username
    limit case when qq = '' then 200 else 30 end
  ) x;
  return jsonb_build_object('people', res,
    'followers', (select count(*) from public.follows f where f.followee = uid));
end $$;

create or replace function public.set_follow(username text, follow boolean) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare uid uuid := auth.uid(); target uuid;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select p.id into target from public.profiles p where p.username = set_follow.username;
  if target is null then raise exception 'That user no longer exists.' using errcode = 'PT404'; end if;
  if target = uid then raise exception 'You can''t follow yourself.' using errcode = '22023'; end if;
  if follow then
    insert into public.follows (followee) values (target) on conflict do nothing;
  else
    delete from public.follows f where f.follower = uid and f.followee = target;
  end if;
  return jsonb_build_object('following', follow);
end $$;

-- Sessions from you, people you follow and your gym, newest first. Notes are never included.
create or replace function public.feed(page text default '') returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare uid uuid := auth.uid(); gym bigint := private.my_gym(); bd date; bt bigint; res jsonb; n integer; ld date; lt bigint;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  page := coalesce(page, '');
  if page <> '' then
    if page !~ '^\d{4}-\d{2}-\d{2}\|\d{1,15}$' then raise exception 'Bad page cursor.' using errcode = '22023'; end if;
    bd := split_part(page, '|', 1)::date; bt := split_part(page, '|', 2)::bigint;
  end if;
  with r as (
    select jsonb_build_object(
        'id', s.cid, 'username', u.username, 'displayName', u.display_name, 'isMe', s.user_id = uid,
        'ex', s.ex, 'exName', s.ex_name, 'date', to_char(s.date, 'YYYY-MM-DD'), 't', s.t, 'sets', s.sets, 'rir', s.rir,
        'e1rm', s.best_e1rm,
        'pr', s.top_kg > 0 and coalesce(s.best_e1rm > (
          select max(p.best_e1rm) from public.sessions p
          where p.user_id = s.user_id and p.ex = s.ex and not p.deleted and p.top_kg > 0
            and (p.date < s.date or (p.date = s.date and p.t < s.t))) + 0.005, false)) as j,
      s.date as d, s.t as t
    from public.sessions s join public.profiles u on u.id = s.user_id
    where not s.deleted
      and (s.user_id = uid or (u.share and (
            exists (select 1 from public.follows f where f.follower = uid and f.followee = s.user_id)
            or (gym is not null and exists (select 1 from public.gym_members gm where gm.user_id = s.user_id and gm.gym_id = gym)))))
      and (bd is null or s.date < bd or (s.date = bd and s.t < bt))
    order by s.date desc, s.t desc
    limit 30)
  select coalesce(jsonb_agg(r.j order by r.d desc, r.t desc), '[]'::jsonb), count(*),
         (array_agg(r.d order by r.d, r.t))[1], (array_agg(r.t order by r.d, r.t))[1]
    into res, n, ld, lt
  from r;
  return jsonb_build_object('items', res,
    'next', case when n = 30 then to_char(ld, 'YYYY-MM-DD') || '|' || lt else null end);
end $$;

create or replace function public.gyms_list(q text default '') returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare qq text := btrim(coalesce(q, ''));
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if char_length(qq) > 80 then raise exception 'Search is too long.' using errcode = '22023'; end if;
  return jsonb_build_object('gyms', coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'city', x.city, 'members', x.members) order by x.members desc, x.name)
    from (
      select g.id, g.name, g.city, count(gm.user_id) as members
      from public.gyms g left join public.gym_members gm on gm.gym_id = g.id
      where qq = '' or g.name ilike '%' || private.like_escape(qq) || '%' or g.city ilike '%' || private.like_escape(qq) || '%'
      group by g.id, g.name, g.city
      order by members desc, g.name
      limit 30) x), '[]'::jsonb));
end $$;

-- Add a gym (or join the one with the same name and city) and make it yours.
create or replace function public.gym_create(name text, city text default '') returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare nm text := btrim(regexp_replace(coalesce(name, ''), '\s+', ' ', 'g')); ct text := btrim(regexp_replace(coalesce(city, ''), '\s+', ' ', 'g')); gid bigint;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if char_length(nm) not between 2 and 80 then raise exception 'Gym name should be 2 to 80 characters.' using errcode = '22023'; end if;
  if char_length(ct) > 80 then raise exception 'City can be at most 80 characters.' using errcode = '22023'; end if;
  select g.id into gid from public.gyms g where g.name = nm and g.city = ct;
  if gid is null then
    insert into public.gyms (name, city) values (nm, ct) returning id into gid;
  end if;
  insert into public.gym_members (gym_id) values (gid) on conflict (user_id) do update set gym_id = excluded.gym_id;
  return public.me();
end $$;

create or replace function public.gym_join(gym bigint) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if not exists (select 1 from public.gyms g where g.id = gym) then raise exception 'That gym no longer exists.' using errcode = 'PT404'; end if;
  insert into public.gym_members (gym_id) values (gym) on conflict (user_id) do update set gym_id = excluded.gym_id;
  return public.me();
end $$;

create or replace function public.gym_leave() returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  delete from public.gym_members gm where gm.user_id = auth.uid();
  return public.me();
end $$;

-- Leaderboards. scope: 'all' or 'gym'. board: an exercise id, 'big3' (squat + bench + deadlift total) or 'sessions'.
-- metric: 'e1rm' or 'top'. win: '90' days or 'all'. Only people who share their training are listed (plus yourself).
create or replace function public.leaderboard(scope text default 'all', board text default 'big3', metric text default 'e1rm', win text default '90')
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  uid uuid := auth.uid(); gym bigint := private.my_gym();
  sc text := case when scope = 'gym' then 'gym' else 'all' end;
  top boolean := metric = 'top';
  from_d date := current_date - case when win = 'all' then 36500 else 90 end;
  b text := coalesce(nullif(board, ''), 'big3');
  big3 text[] := array['c-barbell-back-squat', 'c-barbell-bench-press', 'c-conventional-deadlift'];
  exs jsonb; rows_out jsonb;
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if sc = 'gym' and gym is null then
    return jsonb_build_object('scope', 'gym', 'board', '', 'exercises', '[]'::jsonb, 'rows', '[]'::jsonb, 'noGym', true);
  end if;
  if b not in ('big3', 'sessions') and b !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'Exercise is not valid.' using errcode = '22023'; end if;

  with board_who as (
      select p.id, p.username, p.display_name, g.name as gym_name
      from public.profiles p
      left join public.gym_members gm on gm.user_id = p.id
      left join public.gyms g on g.id = gm.gym_id
      where (p.share or p.id = uid) and (sc = 'all' or gm.gym_id = gym))
    select coalesce(jsonb_agg(jsonb_build_object('id', x.ex, 'name', x.name, 'lifters', x.lifters) order by x.lifters desc, x.n desc), '[]'::jsonb) into exs
  from (
    select s.ex, max(s.ex_name) as name, count(distinct s.user_id) as lifters, count(*) as n
    from public.sessions s join board_who w on w.id = s.user_id
    where not s.deleted and s.top_kg > 0 and s.date >= from_d and s.ex not like 'u-%'
    group by s.ex order by lifters desc, n desc limit 60) x;

  if b = 'sessions' then
    with board_who as (
      select p.id, p.username, p.display_name, g.name as gym_name
      from public.profiles p
      left join public.gym_members gm on gm.user_id = p.id
      left join public.gyms g on g.id = gm.gym_id
      where (p.share or p.id = uid) and (sc = 'all' or gm.gym_id = gym))
    select jsonb_agg(r.j order by r.v desc, r.n desc) into rows_out from (
      select jsonb_build_object('username', w.username, 'displayName', w.display_name, 'gym', w.gym_name, 'isMe', w.id = uid,
                                'value', count(distinct s.date), 'sessions', count(*)) as j,
             count(distinct s.date) as v, count(*) as n
      from public.sessions s join board_who w on w.id = s.user_id
      where not s.deleted and s.date >= from_d
      group by w.id, w.username, w.display_name, w.gym_name
      order by v desc, n desc limit 50) r;
  elsif b = 'big3' then
    with board_who as (
      select p.id, p.username, p.display_name, g.name as gym_name
      from public.profiles p
      left join public.gym_members gm on gm.user_id = p.id
      left join public.gyms g on g.id = gm.gym_id
      where (p.share or p.id = uid) and (sc = 'all' or gm.gym_id = gym))
    select jsonb_agg(r.j order by r.v desc) into rows_out from (
      select jsonb_build_object('username', w.username, 'displayName', w.display_name, 'gym', w.gym_name, 'isMe', w.id = uid,
                                'value', sum(x.best), 'sessions', sum(x.n)) as j,
             sum(x.best) as v
      from (
        select s.user_id, s.ex, max(case when top then s.top_kg else s.best_e1rm end) as best, count(*) as n
        from public.sessions s
        where s.ex = any (big3) and not s.deleted and s.top_kg > 0 and s.date >= from_d
        group by s.user_id, s.ex) x
      join board_who w on w.id = x.user_id
      group by w.id, w.username, w.display_name, w.gym_name
      having count(*) = 3
      order by v desc limit 50) r;
  else
    with board_who as (
      select p.id, p.username, p.display_name, g.name as gym_name
      from public.profiles p
      left join public.gym_members gm on gm.user_id = p.id
      left join public.gyms g on g.id = gm.gym_id
      where (p.share or p.id = uid) and (sc = 'all' or gm.gym_id = gym))
    select jsonb_agg(r.j order by r.v desc) into rows_out from (
      select jsonb_build_object('username', w.username, 'displayName', w.display_name, 'gym', w.gym_name, 'isMe', w.id = uid,
                                'value', max(case when top then s.top_kg else s.best_e1rm end), 'sessions', count(*)) as j,
             max(case when top then s.top_kg else s.best_e1rm end) as v
      from public.sessions s join board_who w on w.id = s.user_id
      where s.ex = b and not s.deleted and s.top_kg > 0 and s.date >= from_d
      group by w.id, w.username, w.display_name, w.gym_name
      order by v desc limit 50) r;
  end if;

  return jsonb_build_object('scope', sc, 'board', b, 'metric', case when top then 'top' else 'e1rm' end,
                            'exercises', exs, 'rows', coalesce(rows_out, '[]'::jsonb));
end $$;

-- Is a username free? The sign-up form asks before creating the account. Answers only yes or no.
-- Delete my account (GDPR erasure). Removing the auth user cascades to every table that belongs to it;
-- gyms the person created stay, without an owner. SECURITY DEFINER because only the auth admin may delete users,
-- so it lives in the private schema and can only ever delete the caller.
create or replace function private.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  delete from auth.users where id = uid;
end $$;
create or replace function public.delete_account() returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  perform private.delete_account();
  return jsonb_build_object('deleted', true);
end $$;

create or replace function public.username_available(uname text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(uname, '') ~ '^[a-z0-9_]{3,20}$' and not exists (select 1 from public.profiles p where p.username = uname)
$$;

-- Only signed-in users may call the API functions; nothing is callable without an account.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.me(), public.sync(bigint, jsonb), public.people(text), public.set_follow(text, boolean),
  public.feed(text), public.gyms_list(text), public.gym_create(text, text), public.gym_join(bigint), public.gym_leave(),
  public.leaderboard(text, text, text, text), public.delete_account() to authenticated;
grant execute on function public.username_available(text) to anon, authenticated;
revoke execute on all functions in schema private from public, anon;
grant execute on function private.e1rm(numeric, integer), private.valid_id(text), private.valid_plan(jsonb), private.valid_rate(jsonb), private.bump_rev(uuid),
  private.shares(uuid), private.like_escape(text), private.my_gym(), private.scrub_deleted(), private.delete_account() to authenticated;

-- ---------- Two-step sign-in (authenticator app codes) ----------
-- Once an account has a verified authenticator factor, its sessions only see data after the code step (aal2).
-- Accounts without a factor are unaffected. Restrictive policies are ANDed with the permissive ones above.
create or replace function private.mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2'
    or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
$$;
revoke execute on function private.mfa_ok() from public, anon;
grant execute on function private.mfa_ok() to authenticated;

do $$
declare t text;
begin
  foreach t in array array['profiles','settings','sessions','session_notes','custom_exercises','exercise_prefs','gyms','gym_members','follows'] loop
    execute format('drop policy if exists "two-step: code entered" on public.%I', t);
    execute format('create policy "two-step: code entered" on public.%I as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()))', t);
  end loop;
end $$;

-- delete_account runs as definer and so skips row security: check the code step explicitly
create or replace function private.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if not private.mfa_ok() then raise exception 'Enter your authenticator code first.' using errcode = '42501'; end if;
  delete from auth.users where id = uid;
end $$;
