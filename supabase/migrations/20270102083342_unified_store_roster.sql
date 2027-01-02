-- Staff 0 is the existing owner. Roster eligibility must not grant POS access.
create or replace function public.attendance_can_schedule(who bigint, sid bigint, day_value date)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from public.staff_directory d
    join public.store_locations l on l.id = sid
    left join public.attendance_staff_settings c on c.staff_id = d.id
    where d.id = who and d.active and d.deleted_at is null
      and l.active and not l.is_test and l.store_code <> 'warehouse'
      and ((d.id = 0 and d.job_role = 'admin') or
        (lower(trim(coalesce(d.email,''))) <> 'techm8contact@gmail.com' and public.staff_has_store_access(who, sid)))
      and (c.starts_on is null or c.starts_on <= day_value) and (c.ends_on is null or c.ends_on >= day_value)
  )
$$;

-- Keep the deployed function signatures and grants. Fail if the target clauses changed.
do $edit$
declare
  src text;
  patched text;
begin
  src := pg_get_functiondef('public.attendance_admin_core(text,jsonb)'::regprocedure);
  patched := replace(src, $old$where lower(trim(coalesce(s.email, ''))) <> 'techm8contact@gmail.com' and ((s.active$old$,
    $new$where ((s.id = 0 and s.job_role = 'admin') or lower(trim(coalesce(s.email, ''))) <> 'techm8contact@gmail.com') and ((s.active$new$);
  if patched=src then raise exception 'Unexpected roster staff filter'; end if;
  src := replace(patched, $old$'store_ids', (select coalesce(jsonb_agg(a.store_id), '[]') from public.staff_store_assignments a where a.staff_id = s.id),$old$,
    $new$'pin_exempt', s.id = 0 and s.job_role = 'admin',
          'store_ids', case when s.id = 0 and s.job_role = 'admin' then
            (select coalesce(jsonb_agg(l.id order by l.sort_order),'[]') from public.store_locations l
             where l.active and not l.is_test and l.store_code <> 'warehouse')
          else (select coalesce(jsonb_agg(a.store_id), '[]') from public.staff_store_assignments a where a.staff_id = s.id) end,$new$);
  if patched=src then raise exception 'Unexpected roster store list'; end if;
  execute src;

  -- The owner is exempt from PINs. Never generate false late or absent flags.
  src := pg_get_functiondef('public.roster_alerts()'::regprocedure);
  patched := replace(src, 'where s.work_date=t.at_time::date and s.published',
    'where s.staff_id <> 0 and s.work_date=t.at_time::date and s.published');
  if patched=src then raise exception 'Unexpected alert filter'; end if;
  execute patched;
  src := pg_get_functiondef('public.attendance_summary(bigint,date,boolean)'::regprocedure);
  patched := replace(src,'exists (select from public.attendance_stores e where e.store_id = s.store_id and e.enabled_on <= s.work_date) as tracked',
    's.staff_id <> 0 and exists (select from public.attendance_stores e where e.store_id = s.store_id and e.enabled_on <= s.work_date) as tracked');
  if patched=src then raise exception 'Unexpected time summary'; end if;
  execute patched;
end $edit$;

-- Copy or publish the visible week in one transaction. Reuse store-level validation,
-- locking, travel rules, change notices and audit entries for every affected store.
alter function public.admin_attendance(text,jsonb) rename to attendance_store_admin;
revoke all on function public.attendance_store_admin(text,jsonb) from public,anon,authenticated,service_role;

create function public.admin_attendance(session_token text, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  task text := payload->>'action';
  monday date;
  shop bigint;
  affected integer := 0;
  skipped integer := 0;
  result jsonb;
  snapshot jsonb;
  by_store jsonb;
begin
  if public.is_valid_admin_session(session_token) is not true then raise exception 'Invalid admin session'; end if;
  if task is null or task not in ('publish_all','copy_all') then
    return public.attendance_store_admin(session_token,payload);
  end if;
  monday := (payload->>'week_start')::date;
  if extract(isodow from monday) is distinct from 1 then raise exception 'Select a week starting on Monday.'; end if;
  perform pg_advisory_xact_lock(724018,1);
  perform public.attendance_assert_unlocked(monday);
  perform public.attendance_assert_unlocked(monday+6);
  if task='publish_all' then
    select coalesce(jsonb_object_agg(s.id,s.updated_at),'{}') into snapshot
    from public.attendance_shifts s
    where not s.published and s.work_date between monday and monday+6;
    if snapshot is distinct from payload->'expected_drafts' then
      raise exception 'Drafts changed. Refresh the roster before publishing.';
    end if;
    if exists (select from public.attendance_shifts s where not s.published and s.work_date between monday and monday+6
      and not public.attendance_can_schedule(s.staff_id,s.store_id,s.work_date)) then
      raise exception 'Check staff and store assignments before publishing.';
    end if;
  end if;
  for shop in select id from public.store_locations where active and not is_test and store_code <> 'warehouse' order by id loop
    if task='publish_all' then
      select jsonb_object_agg(s.id,s.updated_at) into by_store from public.attendance_shifts s
        where s.store_id=shop and not s.published and s.work_date between monday and monday+6;
      if by_store is null then continue; end if;
      result := public.attendance_store_admin(session_token,jsonb_build_object('action','publish','store_id',shop,
        'week_start',monday,'expected_drafts',by_store,'approve_travel',coalesce((payload->>'approve_travel')::boolean,false)));
    else
      result := public.attendance_store_admin(session_token,jsonb_build_object('action','copy_week','store_id',shop,'week_start',monday));
    end if;
    affected := affected + (result->>'affected')::int;
    skipped := skipped + (result->>'skipped')::int;
  end loop;
  return jsonb_build_object('ok',true,'affected',affected,'skipped',skipped);
end $$;
revoke all on function public.admin_attendance(text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_attendance(text,jsonb) to anon,authenticated,service_role;
notify pgrst,'reload schema';
