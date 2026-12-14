-- Locate a laptop even when the scan is PREFIX|SERIAL|TAG or a long cleaned barcode.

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
  raw text;
  needle text;
  pipe_serial text;
  tag_hits integer;
  inv_hits integer;
  buried_len integer;
  buried_count integer;
begin
  raw := upper(coalesce(p_code, ''));
  needle := regexp_replace(raw, '[^A-Z0-9]', '', 'g');
  if needle = '' then
    return;
  end if;

  -- RMS|R90Z5BKC|91393 → prefer the serial-shaped pipe segment
  if raw ~ '\|' then
    select seg into pipe_serial
    from unnest(string_to_array(raw, '|')) as seg
    where regexp_replace(seg, '[^A-Z0-9]', '', 'g') ~ '^(R9|PW|P2|PF|PC|MP|PB)[A-Z0-9]{6}$'
       or regexp_replace(seg, '[^A-Z0-9]', '', 'g') ~ '^1H[A-Z0-9]{8}$'
       or regexp_replace(seg, '[^A-Z0-9]', '', 'g') ~ '^SP[A-Z0-9]{7}$'
    order by length(regexp_replace(seg, '[^A-Z0-9]', '', 'g')) desc
    limit 1;

    if pipe_serial is not null then
      needle := regexp_replace(pipe_serial, '[^A-Z0-9]', '', 'g');
    elsif array_length(string_to_array(raw, '|'), 1) >= 3 then
      needle := regexp_replace(split_part(raw, '|', 2), '[^A-Z0-9]', '', 'g');
    end if;
  end if;

  if needle = '' then
    return;
  end if;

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

  if length(needle) > 10 then
    select max(length(a.serial)) into buried_len
    from private.laptop_assets a
    where length(a.serial) between 7 and 10
      and position(upper(a.serial) in needle) > 0;

    if buried_len is not null then
      select count(*) into buried_count
      from private.laptop_assets a
      where length(a.serial) = buried_len
        and position(upper(a.serial) in needle) > 0;

      if buried_count = 1 then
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
        where length(a.serial) = buried_len
          and position(upper(a.serial) in needle) > 0
        order by position(upper(a.serial) in needle) desc
        limit 1;
        return;
      end if;

      return query
      select
        'ambiguous'::text,
        'serial'::text,
        buried_count,
        ''::text, ''::text, ''::text, ''::text, ''::text, ''::text,
        ''::text, ''::text, ''::text, null::integer, ''::text, ''::text;
      return;
    end if;
  end if;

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
