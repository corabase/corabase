create extension if not exists pg_cron;
create table public.users (id uuid primary key references auth.users(id), display_name text);
alter table public.users enable row level security;
create policy "own profile" on public.users using (auth.uid() = id);

create table public.notes (id uuid primary key default gen_random_uuid(), author uuid not null default auth.uid() references auth.users(id), body text);
alter table public.notes enable row level security;
create policy "own notes" on public.notes using (auth.uid() = author);
