-- One-laptop lookup for the cart return desk.
-- The browser can ask for a single serial or asset tag. It cannot list the inventory.

create or replace function private.lookup_laptop_cart(p_code text)
returns table (
  serial text,
  asset_tag text,
  cart_code text,
  model text,
  teacher_name text,
  matched_on text,
  match_count integer
)
language plpgsql
stable
security definer
set search_path = private
as $$
declare
  needle text;
  tag_hits integer;
begin
  needle := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if needle = '' then
    return;
  end if;

  return query
  select
    a.serial,
    a.asset_tag,
    a.cart_code,
    a.model,
    coalesce(a.teacher_name, ''),
    'serial'::text,
    1
  from private.laptop_assets a
  where upper(regexp_replace(a.serial, '[^A-Za-z0-9]', '', 'g')) = needle
  limit 1;

  if found then
    return;
  end if;

  select count(*) into tag_hits
  from private.laptop_assets a
  where upper(regexp_replace(coalesce(a.asset_tag, ''), '[^A-Za-z0-9]', '', 'g')) = needle;

  if tag_hits = 1 then
    return query
    select
      a.serial,
      a.asset_tag,
      a.cart_code,
      a.model,
      coalesce(a.teacher_name, ''),
      'asset_tag'::text,
      1
    from private.laptop_assets a
    where upper(regexp_replace(coalesce(a.asset_tag, ''), '[^A-Za-z0-9]', '', 'g')) = needle
    limit 1;
    return;
  end if;

  if tag_hits > 1 then
    return query
    select
      ''::text,
      ''::text,
      ''::text,
      ''::text,
      ''::text,
      'ambiguous'::text,
      tag_hits;
  end if;
end;
$$;

create or replace function public.lookup_laptop_cart(p_code text)
returns table (
  serial text,
  asset_tag text,
  cart_code text,
  model text,
  teacher_name text,
  matched_on text,
  match_count integer
)
language sql
stable
set search_path = public, private
as $$
  select * from private.lookup_laptop_cart(p_code);
$$;

grant execute on function public.lookup_laptop_cart(text) to anon, authenticated, service_role;
