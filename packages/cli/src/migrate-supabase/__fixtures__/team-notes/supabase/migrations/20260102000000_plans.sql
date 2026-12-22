create table public.plans (id uuid primary key, name text);
alter table public.plans enable row level security;
create policy "by plan claim" on public.plans for select using (name = (auth.jwt() -> 'app_metadata' ->> 'plan'));
