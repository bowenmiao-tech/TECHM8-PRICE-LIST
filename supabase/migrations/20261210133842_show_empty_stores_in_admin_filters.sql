-- Daily Report Admin uses an admin session. Return its filter options with
-- the already authorized reports instead of requiring a staff session.
do $migration$
declare
  definition text;
  original constant text := $p$return jsonb_build_object('ok', true, 'reports', reports_payload);$p$;
begin
  definition := pg_get_functiondef('public.get_daily_reports(text,text,text)'::regprocedure);
  if strpos(definition, original) = 0 then
    raise exception 'Unexpected return value for get_daily_reports';
  end if;
  execute replace(definition, original, $r$return jsonb_build_object(
    'ok', true,
    'reports', reports_payload,
    'stores', coalesce((
      select jsonb_agg(
        jsonb_build_object('store_code', store.store_code, 'store_name', store.store_name)
        order by store.sort_order, store.store_name
      )
      from public.store_locations store
      where store.active and not store.is_test and store.store_code <> 'warehouse'
    ), '[]'::jsonb)
  );$r$);
end;
$migration$;

-- Include stores with no devices in the selected group so their stock can
-- still be inspected. Preserve historical locations with matching devices.
do $migration$
declare
  definition text;
  matches integer;
  pattern constant text := $p$select store\.store_code, store\.store_name, count\(\*\)::integer as device_count\s+from public\.pos_used_devices device\s+join public\.store_locations store on store\.id = device\.store_id( and not store\.is_test)?\s+where device\.status = any\(wanted_statuses\)\s+group by store\.store_code, store\.store_name$p$;
begin
  definition := pg_get_functiondef('public.get_admin_used_device_stock(text,jsonb)'::regprocedure);
  select count(*) into matches from regexp_matches(definition, pattern, 'g');
  if matches <> 1 then
    raise exception 'Unexpected store list for get_admin_used_device_stock: found %', matches;
  end if;
  execute regexp_replace(definition, pattern, $r$select
      store.store_code, store.store_name, count(device.id)::integer as device_count
    from public.store_locations store
    left join public.pos_used_devices device
      on device.store_id = store.id and device.status = any(wanted_statuses)
    where not store.is_test
      and ((store.active and store.store_code <> 'warehouse') or device.id is not null)
    group by store.store_code, store.store_name$r$, 'g');
end;
$migration$;
