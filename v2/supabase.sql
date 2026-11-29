-- Padre Rico v2 — correr UNA vez en Supabase → SQL Editor → New query → Run.
-- Una fila por usuario con todo su estado. Solo el dueño puede leerla o escribirla (RLS).

create table if not exists public.estado (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  version bigint not null default 1,
  updated_at timestamptz not null default now()
);

-- Copias automáticas cuando dos dispositivos chocan: nunca se pierde una versión.
create table if not exists public.estado_respaldos (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  data jsonb not null,
  motivo text,
  created_at timestamptz not null default now()
);

alter table public.estado enable row level security;
alter table public.estado_respaldos enable row level security;

drop policy if exists "solo el dueño" on public.estado;
create policy "solo el dueño" on public.estado
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "solo el dueño" on public.estado_respaldos;
create policy "solo el dueño" on public.estado_respaldos
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select, insert, update on public.estado to authenticated;
grant select, insert on public.estado_respaldos to authenticated;

create or replace function public.tocar_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists estado_updated on public.estado;
create trigger estado_updated before update on public.estado for each row execute function public.tocar_updated_at();
