-- Daily tasks (Kitchen-week) data in the kitchen Supabase project, replacing Netlify Blobs.
-- Same key/value shape as the old /api/data. Access is checked against the kitchen app's
-- site code + PIN (public.date_labels). The table is closed to the public API.
-- Not applied yet: run it in Supabase → SQL Editor when you're ready for the data move.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.kw_data (
  site text not null,
  key text not null check (char_length(key) between 1 and 200),
  value jsonb,
  updated_at timestamptz not null default now(),
  primary key (site, key)
);
alter table public.kw_data enable row level security;
revoke all on public.kw_data from anon, authenticated;

create or replace function public.kw_check(p_site text, p_pin text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce((select pin_hash = extensions.crypt(coalesce(p_pin, ''), pin_hash)
                   from public.date_labels where site = lower(p_site)), false) then
    raise exception 'Wrong PIN' using errcode = '28000';
  end if;
end $$;

create or replace function public.kw_get(p_site text, p_pin text, p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.kw_check(p_site, p_pin);
  return (select value from public.kw_data where site = lower(p_site) and key = p_key);
end $$;

create or replace function public.kw_set(p_site text, p_pin text, p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kw_check(p_site, p_pin);
  if octet_length(coalesce(p_value::text, '')) > 5000000 then raise exception 'Too big'; end if;
  insert into public.kw_data(site, key, value) values (lower(p_site), p_key, p_value)
  on conflict (site, key) do update set value = excluded.value, updated_at = now();
end $$;

create or replace function public.kw_list(p_site text, p_pin text, p_prefix text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.kw_check(p_site, p_pin);
  return coalesce((select jsonb_agg(key order by key) from public.kw_data
                   where site = lower(p_site) and starts_with(key, coalesce(p_prefix, ''))), '[]'::jsonb);
end $$;

create or replace function public.kw_delete(p_site text, p_pin text, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kw_check(p_site, p_pin);
  delete from public.kw_data where site = lower(p_site) and key = p_key;
end $$;

revoke all on function public.kw_check(text, text) from public, anon, authenticated;
revoke all on function public.kw_get(text, text, text), public.kw_set(text, text, text, jsonb),
  public.kw_list(text, text, text), public.kw_delete(text, text, text) from public;
grant execute on function public.kw_get(text, text, text), public.kw_set(text, text, text, jsonb),
  public.kw_list(text, text, text), public.kw_delete(text, text, text) to anon, authenticated;
