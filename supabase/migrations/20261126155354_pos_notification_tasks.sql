create table public.pos_tracker_resets (
  store_id bigint not null references public.store_locations(id),
  week_start date not null,
  submission_id bigint not null,
  primary key (store_id, week_start)
);

alter table public.pos_tracker_resets enable row level security;
revoke all on table public.pos_tracker_resets from public, anon, authenticated;

-- All existing weekly count reset paths delete the current submission.
create function public.pos_record_tracker_reset()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status in ('pending', 'approved') then
    insert into public.pos_tracker_resets (store_id, week_start, submission_id)
    values (old.store_id, old.week_start, old.id)
    on conflict (store_id, week_start) do update
      set submission_id = greatest(public.pos_tracker_resets.submission_id, excluded.submission_id);
  end if;
  return old;
end;
$$;
revoke all on function public.pos_record_tracker_reset() from public, anon, authenticated;

create trigger pos_record_tracker_reset
after delete on public.lcd_inventory_count_submissions
for each row execute function public.pos_record_tracker_reset();

create function public.get_pos_notification_tasks(session_token text, target_store_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  access jsonb := public.verify_staff_store_access(session_token, target_store_code);
  store_id_value bigint;
  tracker_form jsonb;
  tracker jsonb;
  listings jsonb;
begin
  if not coalesce((access->>'allowed')::boolean, false) then
    raise exception 'Store access denied';
  end if;

  select id into strict store_id_value
  from public.store_locations where store_code = access->>'store_code';

  tracker_form := public.get_lcd_inventory_count_form(session_token, access->>'store_code');
  if tracker_form->'current_week_submission' = 'null'::jsonb
     and jsonb_array_length(tracker_form->'items') > 0 then
    tracker := jsonb_build_object(
      'week_start', tracker_form->>'week_start',
      'reset_id', coalesce((
        select submission_id from public.pos_tracker_resets
        where store_id = store_id_value and week_start = (tracker_form->>'week_start')::date
      ), 0)
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'device_code', device.device_code,
    'name', concat_ws(' ', device.brand, device.model, device.storage, device.color),
    'blockers', missing.blockers,
    'created_at', device.acquired_at
  ) order by device.acquired_at desc), '[]'::jsonb)
  into listings
  from public.pos_used_devices device
  cross join lateral (select public.pos_used_device_listing_blockers(device.id) as blockers) missing
  where device.store_id = store_id_value
    and device.status in ('inspection', 'ready_for_sale')
    and device.website_status = 'not_published'
    and cardinality(missing.blockers) > 0;

  return jsonb_build_object('ok', true, 'tracker', tracker, 'listings', listings);
end;
$$;

revoke all on function public.get_pos_notification_tasks(text, text) from public, anon, authenticated;
grant execute on function public.get_pos_notification_tasks(text, text) to anon, authenticated, service_role;
