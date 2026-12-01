-- Shared settings for the Date Labels app. One row per site code.
-- The table is closed to the public API; the app only uses the three functions below.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.date_labels (
  site text primary key check (char_length(site) between 4 and 60),
  config jsonb not null,
  pin_hash text not null,
  updated_at timestamptz not null default now()
);
alter table public.date_labels enable row level security;
revoke all on public.date_labels from anon, authenticated;

create or replace function public.dl_get_config(p_site text)
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object('config', config, 'updated_at', updated_at)
  from public.date_labels where site = lower(p_site);
$$;

create or replace function public.dl_check_pin(p_site text, p_pin text)
returns boolean language sql security definer set search_path = '' as $$
  select coalesce((select pin_hash = extensions.crypt(p_pin, pin_hash)
                   from public.date_labels where site = lower(p_site)), false);
$$;

create or replace function public.dl_save_config(p_site text, p_pin text, p_config jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.date_labels;
begin
  if char_length(coalesce(p_pin, '')) < 4 then raise exception 'Wrong PIN'; end if;
  if octet_length(p_config::text) > 5000000 then raise exception 'Too big: use smaller pictures'; end if;
  select * into r from public.date_labels where site = lower(p_site) for update;
  if not found then
    insert into public.date_labels(site, config, pin_hash)
    values (lower(p_site), p_config, extensions.crypt(p_pin, extensions.gen_salt('bf')))
    returning * into r;
  else
    if r.pin_hash <> extensions.crypt(p_pin, r.pin_hash) then raise exception 'Wrong PIN'; end if;
    update public.date_labels set config = p_config, updated_at = now()
    where site = r.site returning * into r;
  end if;
  return jsonb_build_object('updated_at', r.updated_at);
end $$;

revoke all on function public.dl_get_config(text), public.dl_check_pin(text, text), public.dl_save_config(text, text, jsonb) from public;
grant execute on function public.dl_get_config(text), public.dl_check_pin(text, text), public.dl_save_config(text, text, jsonb) to anon, authenticated;
