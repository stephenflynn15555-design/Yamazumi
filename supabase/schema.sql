-- =============================================================
-- Yamazumi schema — run once in Supabase SQL Editor
-- =============================================================

-- Scenarios table: one row per saved scenario.
-- resources and tasks are stored as JSONB for simplicity; this keeps
-- the frontend identical to the local-storage version. Normalized
-- tables can be introduced later if querying inside tasks is needed.
create table if not exists public.scenarios (
  id           text primary key,
  owner_id     uuid references auth.users(id) on delete cascade not null,
  name         text not null,
  takt_seconds numeric not null default 60,
  resources    jsonb not null default '[]'::jsonb,
  tasks        jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists scenarios_owner_idx   on public.scenarios(owner_id);
create index if not exists scenarios_updated_idx on public.scenarios(updated_at desc);

-- Auto-update updated_at on any change
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end
$$;

drop trigger if exists scenarios_touch on public.scenarios;
create trigger scenarios_touch
  before update on public.scenarios
  for each row execute function public.touch_updated_at();

-- =============================================================
-- Row Level Security: users only see/edit their own scenarios
-- =============================================================
alter table public.scenarios enable row level security;

drop policy if exists "read own scenarios"   on public.scenarios;
drop policy if exists "insert own scenarios" on public.scenarios;
drop policy if exists "update own scenarios" on public.scenarios;
drop policy if exists "delete own scenarios" on public.scenarios;

create policy "read own scenarios"
  on public.scenarios for select using (auth.uid() = owner_id);

create policy "insert own scenarios"
  on public.scenarios for insert with check (auth.uid() = owner_id);

create policy "update own scenarios"
  on public.scenarios for update using (auth.uid() = owner_id);

create policy "delete own scenarios"
  on public.scenarios for delete using (auth.uid() = owner_id);
