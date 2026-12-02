-- DEMO: a private test store for the admin account.
--
-- * Only the admin account (techm8contact@gmail.com) can open it: staff can
--   reach only their assigned store, and no staff account is assigned here.
-- * Everything is flagged with store_locations.is_test so admin-wide reports,
--   staff points, the used-device network, device transfers and website
--   publishing ignore DEMO data. DEMO's own store pages work normally.
--
-- The report functions below are patched in place: each pattern must match the
-- live definition exactly the expected number of times, otherwise the whole
-- migration aborts and nothing changes.

alter table public.store_locations
  add column if not exists is_test boolean not null default false;

comment on column public.store_locations.is_test is
  'Private test store (DEMO). Excluded from admin-wide reports, staff points, the used-device network and website publishing.';

insert into public.store_locations (store_code, store_name, sort_order, active, is_test)
values ('demo', 'DEMO', 99, true, true)
on conflict (store_code) do update
set store_name = excluded.store_name,
    sort_order = excluded.sort_order,
    active = true,
    is_test = true,
    updated_at = now();

create or replace function public.pos_is_test_store(target_store_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select store_location.is_test
    from public.store_locations store_location
    where store_location.id = target_store_id
  ), false);
$$;

revoke all on function public.pos_is_test_store(bigint) from public, anon, authenticated;
grant execute on function public.pos_is_test_store(bigint) to service_role;

do $migration$
declare
  patch record;
  target_oid oid;
  definition text;
  match_count integer;
begin
  for patch in
    select *
    from
(values
  ('get_admin_repair_follow_up', $p$and store\.store_code <> 'warehouse'$p$, $r$\& and not store.is_test$r$, 1),
  ('get_admin_store_sales_targets', $p$and store_location\.store_code <> 'warehouse'$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_admin_used_device_alerts', $p$join public\.store_locations store on store\.id = acquisition\.store_id$p$, $r$\& and not store.is_test$r$, 1),
  ('get_admin_used_device_overview', $p$where store_location\.active = true and store_location\.store_code <> 'warehouse'$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_admin_used_device_reconciliation', $p$join public\.store_locations store on store\.id = combined\.store_id$p$, $r$\& and not store.is_test$r$, 1),
  ('get_admin_used_device_register', $p$join public\.store_locations store on store\.id = acquisition\.store_id$p$, $r$\& and not store.is_test$r$, 1),
  ('get_admin_used_device_stock', $p$join public\.store_locations store on store\.id = device\.store_id$p$, $r$\& and not store.is_test$r$, 2),
  ('get_daily_reports', $p$join public\.store_locations stores on stores\.id = report\.store_id$p$, $r$\& and (not stores.is_test or stores.store_code = lower(btrim(coalesce(target_store_code, ''))))$r$, 1),
  ('get_staff_google_review_month_report', $p$on event\.normalized_staff_name = lower\(trim\(staff\.display_name\)\)$p$, $r$\& and not public.pos_is_test_store(event.store_id)$r$, 1),
  ('get_staff_google_review_month_report', $p$join public\.store_locations store_location on store_location\.id = event\.store_id$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_staff_google_review_month_report', $p$from public\.pos_google_review_events;$p$, $r$from public.pos_google_review_events where not public.pos_is_test_store(store_id);$r$, 1),
  ('get_staff_google_review_report', $p$on event\.normalized_staff_name = lower\(trim\(staff\.display_name\)\)$p$, $r$\& and not public.pos_is_test_store(event.store_id)$r$, 1),
  ('get_staff_google_review_report', $p$join public\.store_locations store_location on store_location\.id = event\.store_id$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_staff_google_review_report', $p$from public\.pos_google_review_events;$p$, $r$from public.pos_google_review_events where not public.pos_is_test_store(store_id);$r$, 1),
  ('get_staff_points_month_report_base', $p$join public\.store_locations s on s\.id = o\.store_id$p$, $r$\& and not s.is_test$r$, 1),
  ('get_staff_points_month_report_base', $p$join public\.store_locations store_location on store_location\.id = adjustment\.store_id$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_staff_points_report_base', $p$join public\.store_locations s on s\.id = o\.store_id$p$, $r$\& and not s.is_test$r$, 1),
  ('get_staff_points_report_base', $p$join public\.store_locations store_location on store_location\.id = adjustment\.store_id$p$, $r$\& and not store_location.is_test$r$, 1),
  ('get_staff_points_month_report', $p$array\(select location\.id from public\.store_locations location\)$p$, $r$array(select location.id from public.store_locations location where not location.is_test)$r$, 1),
  ('get_staff_points_month_report', $p$and sales_order\.payment_status = 'paid'$p$, $r$\& and not public.pos_is_test_store(sales_order.store_id)$r$, 1),
  ('get_staff_points_report', $p$array\(select location\.id from public\.store_locations location\)$p$, $r$array(select location.id from public.store_locations location where not location.is_test)$r$, 1),
  ('get_staff_points_report', $p$and sales_order\.payment_status = 'paid'$p$, $r$\& and not public.pos_is_test_store(sales_order.store_id)$r$, 1),
  ('pos_staff_month_points', $p$staff_key\) bundle;$p$, $r$staff_key) bundle where not store_location.is_test;$r$, 1),
  ('pos_staff_month_points', $p$where review_event\.normalized_staff_name = staff_key$p$, $r$\& and not public.pos_is_test_store(review_event.store_id)$r$, 1),
  ('pos_staff_month_hourly_sales', $p$array\(select store_location\.id from public\.store_locations store_location\)$p$, $r$array(select store_location.id from public.store_locations store_location where not store_location.is_test)$r$, 1),
  ('search_pos_used_device_network', $p$where store_location\.active = true$p$, $r$\& and (not store_location.is_test or store_location.store_code = lower(btrim(coalesce(actor_store_code, ''))))$r$, 2),
  ('send_pos_used_device_transfer', $p$raise exception 'A device cannot be sent to the store it is already in'; end if;$p$, $r$\&
  if to_store.is_test or public.pos_is_test_store(from_store_id) then raise exception 'The DEMO store does not take part in device transfers'; end if;$r$, 1),
  ('set_admin_used_device_listing', $p$if price_value = 0 and should_publish then raise exception 'A device cannot go online at zero'; end if;$p$, $r$\&
  if should_publish and public.pos_is_test_store(device_row.store_id) then raise exception 'DEMO store devices cannot go online'; end if;$r$, 1),
  ('enqueue_pos_used_device_publish', $p$if target_action not in \('publish', 'withdraw', 'sold'\) then raise exception 'Invalid publish action'; end if;$p$, $r$\&
  -- DEMO store devices never reach the public website.
  if exists (select 1 from public.pos_used_devices device where device.id = target_device_id and public.pos_is_test_store(device.store_id)) then return null; end if;$r$, 1),
  ('queue_pos_used_device_website_sync', $p$perform public\.enqueue_pos_used_device_publish\(new\.id$p$, $r$if public.pos_is_test_store(new.store_id) then return new; end if;
  \&$r$, 1),
  ('get_lcd_inventory', $p$coalesce\(target_store_code, ''\) = ''(\s+)or stores\.store_code = target_store_code$p$, $r$(coalesce(target_store_code, '') = '' and not stores.is_test)\1or stores.store_code = target_store_code$r$, 1)
) as patch(fn_name, pattern, replacement, expected_count)
  loop
    select p.oid into strict target_oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = patch.fn_name;

    definition := pg_get_functiondef(target_oid);
    select count(*) into match_count from regexp_matches(definition, patch.pattern, 'g');
    if match_count <> patch.expected_count then
      raise exception 'DEMO store patch for %: expected % match(es) of %, found %',
        patch.fn_name, patch.expected_count, patch.pattern, match_count;
    end if;

    execute regexp_replace(definition, patch.pattern, patch.replacement, 'g');
  end loop;
end;
$migration$;
