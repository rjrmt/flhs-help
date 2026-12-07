-- Cart return lookups should hit the serial index, and a long barcode
-- should still find the serial buried inside it, in one pass.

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
  buried_len integer;
  buried_count integer;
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
  where a.serial = needle
  limit 1;

  if found then
    return;
  end if;

  if length(needle) > 10 then
    select max(length(a.serial)) into buried_len
    from private.laptop_assets a
    where length(a.serial) between 7 and 10
      and position(a.serial in needle) > 0;

    if buried_len is not null then
      select count(*) into buried_count
      from private.laptop_assets a
      where length(a.serial) = buried_len
        and position(a.serial in needle) > 0;

      if buried_count = 1 then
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
        where length(a.serial) = buried_len
          and position(a.serial in needle) > 0
        order by position(a.serial in needle) desc
        limit 1;
        return;
      end if;

      return query
      select
        ''::text,
        ''::text,
        ''::text,
        ''::text,
        ''::text,
        'ambiguous'::text,
        buried_count;
      return;
    end if;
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
