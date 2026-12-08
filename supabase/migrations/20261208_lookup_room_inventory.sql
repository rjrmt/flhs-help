-- Room inventory: look up carts/devices by room, or locate one item by serial / asset / PNI / cart code.

create or replace function private.lookup_room_inventory(p_room text)
returns table (
  cart_code text,
  room text,
  building text,
  teacher_name text,
  inventory_number text,
  cart_serial text,
  expected_count integer,
  model_summary text,
  serial text,
  asset_tag text,
  model text
)
language plpgsql
stable
security definer
set search_path = private
as $$
declare
  needle text;
begin
  needle := upper(regexp_replace(coalesce(p_room, ''), '[^A-Za-z0-9]', '', 'g'));
  if needle = '' then
    return;
  end if;

  return query
  with carts as (
    select
      i.cart_code,
      i.room,
      i.building,
      coalesce(i.teacher_name, '') as teacher_name,
      coalesce(i.inventory_number, '') as inventory_number,
      coalesce(i.cart_serial, '') as cart_serial,
      i.expected_count,
      coalesce(i.model_summary, '') as model_summary
    from private.laptop_inventory i
    where upper(regexp_replace(coalesce(i.room, ''), '[^A-Za-z0-9]', '', 'g')) = needle
  )
  select
    c.cart_code,
    c.room,
    c.building,
    c.teacher_name,
    c.inventory_number,
    c.cart_serial,
    c.expected_count,
    c.model_summary,
    coalesce(a.serial, '')::text,
    coalesce(a.asset_tag, '')::text,
    coalesce(a.model, '')::text
  from carts c
  left join private.laptop_assets a
    on upper(regexp_replace(coalesce(a.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
     = upper(regexp_replace(coalesce(c.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
  order by c.cart_code, a.serial nulls first;
end;
$$;

create or replace function public.lookup_room_inventory(p_room text)
returns table (
  cart_code text,
  room text,
  building text,
  teacher_name text,
  inventory_number text,
  cart_serial text,
  expected_count integer,
  model_summary text,
  serial text,
  asset_tag text,
  model text
)
language sql
stable
set search_path = public, private
as $$
  select * from private.lookup_room_inventory(p_room);
$$;

grant execute on function public.lookup_room_inventory(text) to anon, authenticated, service_role;

create or replace function private.lookup_inventory_item(p_code text)
returns table (
  kind text,
  matched_on text,
  match_count integer,
  serial text,
  asset_tag text,
  model text,
  cart_code text,
  inventory_number text,
  cart_serial text,
  room text,
  building text,
  teacher_name text,
  expected_count integer,
  model_summary text,
  assignment_kind text
)
language plpgsql
stable
security definer
set search_path = private
as $$
declare
  needle text;
  tag_hits integer;
  inv_hits integer;
begin
  needle := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if needle = '' then
    return;
  end if;

  -- Exact laptop serial
  return query
  select
    'device'::text,
    'serial'::text,
    1,
    a.serial,
    coalesce(a.asset_tag, ''),
    coalesce(a.model, ''),
    coalesce(a.cart_code, ''),
    coalesce(i.inventory_number, ''),
    coalesce(i.cart_serial, ''),
    coalesce(i.room, ''),
    coalesce(i.building, ''),
    coalesce(nullif(a.teacher_name, ''), i.teacher_name, ''),
    i.expected_count,
    coalesce(i.model_summary, ''),
    coalesce(a.assignment_kind, '')
  from private.laptop_assets a
  left join private.laptop_inventory i
    on upper(regexp_replace(coalesce(i.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
     = upper(regexp_replace(coalesce(a.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
  where upper(regexp_replace(a.serial, '[^A-Za-z0-9]', '', 'g')) = needle
  limit 1;

  if found then
    return;
  end if;

  -- Asset tag (unique only)
  select count(*) into tag_hits
  from private.laptop_assets a
  where upper(regexp_replace(coalesce(a.asset_tag, ''), '[^A-Za-z0-9]', '', 'g')) = needle;

  if tag_hits = 1 then
    return query
    select
      'device'::text,
      'asset_tag'::text,
      1,
      a.serial,
      coalesce(a.asset_tag, ''),
      coalesce(a.model, ''),
      coalesce(a.cart_code, ''),
      coalesce(i.inventory_number, ''),
      coalesce(i.cart_serial, ''),
      coalesce(i.room, ''),
      coalesce(i.building, ''),
      coalesce(nullif(a.teacher_name, ''), i.teacher_name, ''),
      i.expected_count,
      coalesce(i.model_summary, ''),
      coalesce(a.assignment_kind, '')
    from private.laptop_assets a
    left join private.laptop_inventory i
      on upper(regexp_replace(coalesce(i.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
       = upper(regexp_replace(coalesce(a.cart_code, ''), '[^A-Za-z0-9]', '', 'g'))
    where upper(regexp_replace(coalesce(a.asset_tag, ''), '[^A-Za-z0-9]', '', 'g')) = needle
    limit 1;
    return;
  end if;

  if tag_hits > 1 then
    return query
    select
      'ambiguous'::text,
      'asset_tag'::text,
      tag_hits,
      ''::text, ''::text, ''::text, ''::text, ''::text, ''::text,
      ''::text, ''::text, ''::text, null::integer, ''::text, ''::text;
    return;
  end if;

  -- PNI / inventory number on the cart record
  select count(*) into inv_hits
  from private.laptop_inventory i
  where upper(regexp_replace(coalesce(i.inventory_number, ''), '[^A-Za-z0-9]', '', 'g')) = needle;

  if inv_hits = 1 then
    return query
    select
      'cart'::text,
      'inventory_number'::text,
      1,
      ''::text,
      ''::text,
      coalesce(i.model_summary, ''),
      coalesce(i.cart_code, ''),
      coalesce(i.inventory_number, ''),
      coalesce(i.cart_serial, ''),
      coalesce(i.room, ''),
      coalesce(i.building, ''),
      coalesce(i.teacher_name, ''),
      i.expected_count,
      coalesce(i.model_summary, ''),
      ''::text
    from private.laptop_inventory i
    where upper(regexp_replace(coalesce(i.inventory_number, ''), '[^A-Za-z0-9]', '', 'g')) = needle
    limit 1;
    return;
  end if;

  if inv_hits > 1 then
    return query
    select
      'ambiguous'::text,
      'inventory_number'::text,
      inv_hits,
      ''::text, ''::text, ''::text, ''::text, ''::text, ''::text,
      ''::text, ''::text, ''::text, null::integer, ''::text, ''::text;
    return;
  end if;

  -- Cart serial sticker
  select count(*) into inv_hits
  from private.laptop_inventory i
  where upper(regexp_replace(coalesce(i.cart_serial, ''), '[^A-Za-z0-9]', '', 'g')) = needle;

  if inv_hits = 1 then
    return query
    select
      'cart'::text,
      'cart_serial'::text,
      1,
      ''::text,
      ''::text,
      coalesce(i.model_summary, ''),
      coalesce(i.cart_code, ''),
      coalesce(i.inventory_number, ''),
      coalesce(i.cart_serial, ''),
      coalesce(i.room, ''),
      coalesce(i.building, ''),
      coalesce(i.teacher_name, ''),
      i.expected_count,
      coalesce(i.model_summary, ''),
      ''::text
    from private.laptop_inventory i
    where upper(regexp_replace(coalesce(i.cart_serial, ''), '[^A-Za-z0-9]', '', 'g')) = needle
    limit 1;
    return;
  end if;

  if inv_hits > 1 then
    return query
    select
      'ambiguous'::text,
      'cart_serial'::text,
      inv_hits,
      ''::text, ''::text, ''::text, ''::text, ''::text, ''::text,
      ''::text, ''::text, ''::text, null::integer, ''::text, ''::text;
    return;
  end if;

  -- Cart code (C69, etc.)
  return query
  select
    'cart'::text,
    'cart_code'::text,
    1,
    ''::text,
    ''::text,
    coalesce(i.model_summary, ''),
    coalesce(i.cart_code, ''),
    coalesce(i.inventory_number, ''),
    coalesce(i.cart_serial, ''),
    coalesce(i.room, ''),
    coalesce(i.building, ''),
    coalesce(i.teacher_name, ''),
    i.expected_count,
    coalesce(i.model_summary, ''),
    ''::text
  from private.laptop_inventory i
  where upper(regexp_replace(coalesce(i.cart_code, ''), '[^A-Za-z0-9]', '', 'g')) = needle
  limit 1;
end;
$$;

create or replace function public.lookup_inventory_item(p_code text)
returns table (
  kind text,
  matched_on text,
  match_count integer,
  serial text,
  asset_tag text,
  model text,
  cart_code text,
  inventory_number text,
  cart_serial text,
  room text,
  building text,
  teacher_name text,
  expected_count integer,
  model_summary text,
  assignment_kind text
)
language sql
stable
set search_path = public, private
as $$
  select * from private.lookup_inventory_item(p_code);
$$;

grant execute on function public.lookup_inventory_item(text) to anon, authenticated, service_role;
