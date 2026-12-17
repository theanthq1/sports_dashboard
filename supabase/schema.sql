create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;
create extension if not exists supabase_vault with schema vault;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create table if not exists public.runs (
  id bigint generated always as identity primary key,
  sport text not null check (sport in ('ncaabm', 'nba')),
  run_date date not null,
  status text not null default 'active' check (status in ('active', 'complete', 'failed')),
  created_at timestamptz not null default now(),
  unique (sport, run_date)
);

create table if not exists public.games (
  id bigint generated always as identity primary key,
  run_id bigint not null references public.runs(id) on delete cascade,
  event_id text not null,
  sport text not null,
  away_team text not null,
  home_team text not null,
  start_time timestamptz not null,
  game_status text not null default 'waiting'
    check (game_status in ('waiting', 'pre_game', 'active', 'result')),
  line_status text not null default 'pending'
    check (line_status in ('pending', 'unchanged', 'moved', 'missing')),
  winner text,
  loser text,
  away_score integer,
  home_score integer,
  result_updated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (run_id, event_id)
);

create table if not exists public.game_lines (
  id bigint generated always as identity primary key,
  game_id bigint not null references public.games(id) on delete cascade,
  sportsbook text not null,
  team text not null,
  opening_spread numeric,
  fifteen_minute_spread numeric,
  line_status text not null default 'pending'
    check (line_status in ('pending', 'unchanged', 'moved', 'missing')),
  checked_at timestamptz,
  unique (game_id, sportsbook, team)
);

create table if not exists public.scheduled_checks (
  id bigint generated always as identity primary key,
  game_id bigint not null references public.games(id) on delete cascade,
  target_time timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  locked_at timestamptz,
  processed_at timestamptz,
  error_message text,
  unique (game_id)
);

create index if not exists games_start_time_idx on public.games(start_time);
create index if not exists checks_due_idx on public.scheduled_checks(status, target_time);

create or replace function public.claim_due_checks(p_now timestamptz)
returns setof public.scheduled_checks
language sql
security definer
set search_path = public
as $$
  update public.scheduled_checks
  set status = 'processing', locked_at = p_now, error_message = null
  where id in (
    select id
    from public.scheduled_checks
    where status = 'pending' and target_time <= p_now
    order by target_time
    for update skip locked
  )
  returning *;
$$;

alter table public.runs enable row level security;
alter table public.games enable row level security;
alter table public.game_lines enable row level security;
alter table public.scheduled_checks enable row level security;

drop policy if exists "authenticated users can read runs" on public.runs;
create policy "authenticated users can read runs"
  on public.runs for select to authenticated using (true);
drop policy if exists "authenticated users can read games" on public.games;
create policy "authenticated users can read games"
  on public.games for select to authenticated using (true);
drop policy if exists "authenticated users can read lines" on public.game_lines;
create policy "authenticated users can read lines"
  on public.game_lines for select to authenticated using (true);

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'sports-dashboard-process-due-checks';
exception when undefined_table then null;
end $$;

select cron.schedule(
  'sports-dashboard-process-due-checks',
  '* * * * *',
  $$select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/process-due-checks',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb
  );$$
);

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'sports-dashboard-update-statuses';
exception when undefined_table then null;
end $$;

select cron.schedule(
  'sports-dashboard-update-statuses',
  '* * * * *',
  $$select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/update-statuses',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb
  );$$
);

do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'sports-dashboard-update-results';
exception when undefined_table then null;
end $$;

select cron.schedule(
  'sports-dashboard-update-results',
  '*/10 * * * *',
  $$select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/update-results',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{}'::jsonb
  );$$
);
