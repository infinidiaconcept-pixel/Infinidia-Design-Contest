-- =====================================================================
-- Infinidia Designers Contest (IDC) portal - database schema
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run once on a fresh project.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- settings
create table public.settings (
  key   text primary key,
  value jsonb not null
);
insert into public.settings(key, value) values
  ('criteria', '[
     {"key":"creativity","label":"Creativity","max":30},
     {"key":"brief","label":"Brief adherence","max":30},
     {"key":"typography","label":"Typography","max":20},
     {"key":"execution","label":"Execution","max":20}
   ]'::jsonb),
  ('scores_published',  'false'::jsonb),
  ('leaderboard_public','false'::jsonb),
  ('max_per_brief',     '6'::jsonb);

-- ---------------------------------------------------------------- profiles (roles)
create table public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  role         text not null check (role in ('participant','judge','admin')),
  display_name text
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from profiles where user_id = auth.uid() and role = 'admin');
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from profiles where user_id = auth.uid() and role in ('admin','judge'));
$$;

-- ---------------------------------------------------------------- registrations = participants
create sequence public.idc_seq start 1;

create table public.registrations (
  id              uuid primary key default gen_random_uuid(),
  full_name       text not null,
  email           text not null,
  phone           text,
  portfolio       text,
  note            text,
  status          text not null default 'pending' check (status in ('pending','approved','rejected')),
  participant_code text unique,          -- e.g. IDC-014
  activation_code  text,                 -- one-time, cleared after activation
  login_email      text unique,          -- hidden technical email used for password login
  activated       boolean not null default false,
  user_id         uuid unique references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  reviewed_at     timestamptz
);

-- ---------------------------------------------------------------- briefs
create table public.briefs (
  id         uuid primary key default gen_random_uuid(),
  day_no     int  not null unique check (day_no between 1 and 10),
  category   text not null,
  title      text not null,
  description text,
  flyer_path text,                        -- path in 'flyers' bucket
  opens_at   timestamptz not null default now(),
  deadline   timestamptz not null,
  published  boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- submissions
create table public.submissions (
  id               uuid primary key default gen_random_uuid(),
  brief_id         uuid not null references public.briefs(id) on delete cascade,
  participant_id   uuid not null references public.registrations(id) on delete cascade,
  participant_code text not null,
  file_path        text not null,         -- path in 'designs' bucket
  title            text,
  link             text,                  -- optional Behance / Drive link
  is_late          boolean not null default false,
  created_at       timestamptz not null default now()
);
create index on public.submissions(brief_id);
create index on public.submissions(participant_id);

-- ---------------------------------------------------------------- scores
create table public.scores (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions(id) on delete cascade,
  judge_id      uuid not null references auth.users(id) on delete cascade,
  marks         jsonb not null,           -- {"creativity":25,...}
  total         numeric not null default 0,
  comment       text,
  updated_at    timestamptz not null default now(),
  unique (submission_id, judge_id)
);

-- ---------------------------------------------------------------- triggers
create or replace function public.submissions_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare r registrations; b briefs; n int; mx int;
begin
  select * into r from registrations
   where user_id = auth.uid() and status = 'approved' and activated;
  if not found then raise exception 'Not an active participant'; end if;

  select * into b from briefs where id = new.brief_id and published and opens_at <= now();
  if not found then raise exception 'This brief is not open'; end if;

  if new.file_path not like auth.uid()::text || '/%' then
    raise exception 'Invalid file path';
  end if;

  select coalesce((value #>> '{}')::int, 6) into mx from settings where key = 'max_per_brief';
  select count(*) into n from submissions where brief_id = new.brief_id and participant_id = r.id;
  if n >= coalesce(mx, 6) then
    raise exception 'You have reached the limit of % designs for this brief', coalesce(mx, 6);
  end if;

  new.participant_id   := r.id;
  new.participant_code := r.participant_code;
  new.is_late          := now() > b.deadline;   -- accepted but flagged
  new.created_at       := now();
  return new;
end $$;
create trigger trg_submissions_before_insert before insert on public.submissions
  for each row execute function public.submissions_before_insert();

create or replace function public.scores_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare c jsonb; v numeric; tot numeric := 0;
begin
  for c in select * from jsonb_array_elements((select value from settings where key = 'criteria')) loop
    v := coalesce((new.marks ->> (c ->> 'key'))::numeric, 0);
    if v < 0 or v > (c ->> 'max')::numeric then
      raise exception 'Mark for % must be between 0 and %', c ->> 'label', c ->> 'max';
    end if;
    tot := tot + v;
  end loop;
  new.total := tot;
  new.updated_at := now();
  return new;
end $$;
create trigger trg_scores_before_write before insert or update on public.scores
  for each row execute function public.scores_before_write();

-- ---------------------------------------------------------------- RPC: public registration request
create or replace function public.request_access(p_name text, p_email text, p_phone text, p_portfolio text, p_note text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_email),'') = '' then
    raise exception 'Name and email are required';
  end if;
  if exists(select 1 from registrations where lower(email) = lower(trim(p_email)) and status in ('pending','approved')) then
    raise exception 'A request with this email already exists';
  end if;
  insert into registrations(full_name, email, phone, portfolio, note)
  values (trim(p_name), lower(trim(p_email)), trim(p_phone), trim(p_portfolio), trim(p_note));
  return 'ok';
end $$;

-- ---------------------------------------------------------------- RPC: admin
create or replace function public.admin_approve(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare code text; act text; lemail text; r registrations;
begin
  if not is_admin() then raise exception 'Admins only'; end if;
  select * into r from registrations where id = p_id;
  if not found then raise exception 'Not found'; end if;
  if r.status = 'approved' and r.participant_code is not null then
    return jsonb_build_object('code', r.participant_code, 'activation', r.activation_code);
  end if;
  code   := 'IDC-' || lpad(nextval('idc_seq')::text, 3, '0');
  act    := upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 8));
  lemail := lower(code) || '-' || substr(encode(gen_random_bytes(6), 'hex'), 1, 10) || '@idc-portal.app';
  update registrations set status='approved', participant_code=code, activation_code=act,
         login_email=lemail, reviewed_at=now() where id = p_id;
  return jsonb_build_object('code', code, 'activation', act);
end $$;

create or replace function public.admin_reject(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admins only'; end if;
  update registrations set status='rejected', reviewed_at=now() where id = p_id and not activated;
end $$;

-- new activation code (for someone who lost theirs before activating)
create or replace function public.admin_new_activation(p_id uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare act text;
begin
  if not is_admin() then raise exception 'Admins only'; end if;
  act := upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 8));
  update registrations set activation_code = act where id = p_id and status='approved' and not activated;
  return act;
end $$;

-- forgot-password helper: admin sets a new password for an activated participant
create or replace function public.admin_set_password(p_id uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid;
begin
  if not is_admin() then raise exception 'Admins only'; end if;
  if length(coalesce(p_password,'')) < 8 then raise exception 'Password must be at least 8 characters'; end if;
  select user_id into uid from registrations where id = p_id and activated;
  if uid is null then raise exception 'Participant is not activated'; end if;
  update auth.users set encrypted_password = crypt(p_password, gen_salt('bf')) where id = uid;
end $$;

-- ---------------------------------------------------------------- RPC: login + activation
-- Returns the technical email for an ID (or the email itself for judges/admin).
create or replace function public.login_email_for(p_identifier text) returns text
language plpgsql security definer set search_path = public as $$
declare e text;
begin
  if position('@' in p_identifier) > 0 then return lower(trim(p_identifier)); end if;
  select login_email into e from registrations
   where participant_code = upper(trim(p_identifier)) and activated;
  return e;
end $$;

create or replace function public.activation_prepare(p_code text, p_email text, p_activation text) returns text
language plpgsql security definer set search_path = public as $$
declare e text;
begin
  select login_email into e from registrations
   where participant_code = upper(trim(p_code)) and lower(email) = lower(trim(p_email))
     and activation_code = upper(trim(p_activation)) and status='approved' and not activated;
  if e is null then raise exception 'Those details do not match. Check your ID, email and activation code.'; end if;
  return e;
end $$;

create or replace function public.activation_complete(p_code text, p_activation text) returns void
language plpgsql security definer set search_path = public as $$
declare r registrations;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select * into r from registrations
   where participant_code = upper(trim(p_code)) and activation_code = upper(trim(p_activation))
     and status='approved' and not activated;
  if not found then raise exception 'Invalid activation'; end if;
  update registrations set user_id = auth.uid(), activated = true, activation_code = null where id = r.id;
  insert into profiles(user_id, role, display_name) values (auth.uid(), 'participant', r.full_name)
  on conflict (user_id) do nothing;
end $$;

create or replace function public.my_profile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'role', p.role,
    'name', p.display_name,
    'code', (select participant_code from registrations where user_id = p.user_id)
  ) from profiles p where p.user_id = auth.uid();
$$;

-- ---------------------------------------------------------------- RPC: results
-- A participant's own scores. Empty until the admin publishes.
create or replace function public.my_results() returns table(
  submission_id uuid, brief_id uuid, avg_total numeric, judges int, comments jsonb)
language sql stable security definer set search_path = public as $$
  select s.id, s.brief_id, round(avg(sc.total), 1), count(sc.id)::int,
         coalesce(jsonb_agg(sc.comment) filter (where coalesce(sc.comment,'') <> ''), '[]'::jsonb)
  from submissions s
  join registrations r on r.id = s.participant_id and r.user_id = auth.uid()
  join scores sc on sc.submission_id = s.id
  where (select (value #>> '{}')::boolean from settings where key = 'scores_published')
  group by s.id;
$$;

-- Leaderboard.
-- Rule: each design's score = average of the judges' totals.
--       a participant's score for a brief = their BEST design that day.
--       overall total = sum over all briefs (max 10 x 100 = 1000).
create or replace function public.leaderboard() returns table(
  code text, full_name text, total numeric, briefs_scored int, late_count int, per_brief jsonb)
language sql stable security definer set search_path = public as $$
  with sub as (
    select s.id, s.brief_id, s.participant_id, avg(sc.total) a
    from submissions s join scores sc on sc.submission_id = s.id
    group by s.id
  ),
  best as (
    select participant_id, brief_id, max(a) m from sub group by 1, 2
  ),
  agg as (
    select b.participant_id, sum(b.m) total, count(*)::int n,
           jsonb_object_agg(br.day_no::text, round(b.m, 1)) per_brief
    from best b join briefs br on br.id = b.brief_id group by 1
  )
  select r.participant_code,
         case when is_admin() or coalesce((select (value #>> '{}')::boolean from settings where key='leaderboard_public'), false)
              then r.full_name else null end,
         round(a.total, 1), a.n,
         (select count(*)::int from submissions x where x.participant_id = r.id and x.is_late),
         a.per_brief
  from agg a join registrations r on r.id = a.participant_id
  where is_staff() or coalesce((select (value #>> '{}')::boolean from settings where key='leaderboard_public'), false)
  order by a.total desc;
$$;

-- ---------------------------------------------------------------- Row Level Security
alter table public.settings       enable row level security;
alter table public.profiles       enable row level security;
alter table public.registrations  enable row level security;
alter table public.briefs         enable row level security;
alter table public.submissions    enable row level security;
alter table public.scores         enable row level security;

create policy settings_read   on public.settings for select to authenticated using (true);
create policy settings_admin  on public.settings for all    to authenticated using (is_admin()) with check (is_admin());

create policy profiles_read   on public.profiles for select to authenticated using (user_id = auth.uid() or is_staff());

create policy reg_own    on public.registrations for select to authenticated using (user_id = auth.uid());
create policy reg_admin  on public.registrations for select to authenticated using (is_admin());

create policy briefs_read  on public.briefs for select to authenticated
  using (is_staff() or (published and opens_at <= now()));
create policy briefs_admin on public.briefs for all to authenticated using (is_admin()) with check (is_admin());

create policy sub_read   on public.submissions for select to authenticated
  using (is_staff() or participant_id in (select id from registrations where user_id = auth.uid()));
create policy sub_insert on public.submissions for insert to authenticated with check (true);  -- trigger enforces everything
create policy sub_delete on public.submissions for delete to authenticated
  using (participant_id in (select id from registrations where user_id = auth.uid())
         and not exists (select 1 from scores where submission_id = submissions.id));
create policy sub_admin_delete on public.submissions for delete to authenticated using (is_admin());

create policy sc_read   on public.scores for select to authenticated using (judge_id = auth.uid() or is_admin());
create policy sc_insert on public.scores for insert to authenticated with check (judge_id = auth.uid() and is_staff());
create policy sc_update on public.scores for update to authenticated
  using (judge_id = auth.uid() and is_staff()) with check (judge_id = auth.uid() and is_staff());

-- ---------------------------------------------------------------- Storage
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('flyers',  'flyers',  true, 5242880, array['image/jpeg','image/png','image/webp']),
  ('designs', 'designs', true, 3145728, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy flyers_admin_write on storage.objects for all to authenticated
  using (bucket_id = 'flyers' and public.is_admin()) with check (bucket_id = 'flyers' and public.is_admin());
create policy designs_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'designs' and (storage.foldername(name))[1] = auth.uid()::text);
create policy designs_delete on storage.objects for delete to authenticated
  using (bucket_id = 'designs' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- ---------------------------------------------------------------- Public (anon) access to the registration RPCs
grant execute on function public.request_access(text,text,text,text,text) to anon, authenticated;
grant execute on function public.login_email_for(text) to anon, authenticated;
grant execute on function public.activation_prepare(text,text,text) to anon, authenticated;

-- =====================================================================
-- AFTER running this file: create the admin + 4 judges (see SETUP.md, step 4)
--   1. Supabase > Authentication > Users > Add user (email + password, tick "Auto Confirm")
--   2. Run, once per person (change email / role / name):
--      insert into public.profiles(user_id, role, display_name)
--      select id, 'admin', 'Organizer' from auth.users where email = 'you@example.com';
--      -- role is 'admin' or 'judge'
-- =====================================================================
