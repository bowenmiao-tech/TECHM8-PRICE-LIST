-- Roster review. Keep existing rows and RPC grants. Use the staff lock shared
-- with POS punches, and serialize admin writes so lock/copy/publish cannot race.
alter table public.attendance_leave add column updated_at timestamptz not null default now();

create or replace function public.attendance_can_schedule(who bigint, sid bigint, day_value date)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from public.staff_directory d
      join public.store_locations l on l.id = sid
      left join public.attendance_staff_settings c on c.staff_id = d.id
    where d.id = who and d.active and d.deleted_at is null and lower(trim(coalesce(d.email,''))) <> 'techm8contact@gmail.com'
      and l.active and not l.is_test and l.store_code <> 'warehouse' and public.staff_has_store_access(who, sid)
      and (c.starts_on is null or c.starts_on <= day_value) and (c.ends_on is null or c.ends_on >= day_value)
  )
$$;
revoke all on function public.attendance_can_schedule(bigint,bigint,date) from public, anon, authenticated;

-- Freezing roster rows alone is insufficient. Later target and grace edits must
-- not recalculate a closed fortnight. Existing locks retain the current rules.
alter table public.attendance_periods
  add column grace_minutes integer,
  add column step_minutes integer,
  add column targets jsonb;

create or replace function public.attendance_rounded(raw_minutes integer, grace integer, step integer)
returns integer language sql immutable set search_path = '' as $$
  select case when coalesce(raw_minutes, 0) <= grace then 0
    else (ceil(raw_minutes / step::numeric) * step)::integer end
$$;
revoke all on function public.attendance_rounded(integer, integer, integer) from public, anon, authenticated;

create or replace function public.attendance_rounded(raw_minutes integer) returns integer
language sql stable set search_path = '' as $$
  select public.attendance_rounded(raw_minutes, s.grace_minutes, s.step_minutes) from public.attendance_settings s
$$;

-- The only place that turns punches into minutes. Punches count by displayed minute.
create or replace function public.attendance_record_payload(target_id bigint) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  r public.attendance_records%rowtype;
  shift public.attendance_shifts%rowtype;
  settings public.attendance_settings%rowtype;
  r_start time; r_end time; r_break integer;
  t_in timestamptz; t_out timestamptz; t_end timestamptz; t_paid timestamptz;
  s_start timestamptz; s_end timestamptz;
  break_total integer := 0; break_paid integer := 0;
  break_list jsonb; worked integer; raw_late integer := 0; raw_early integer := 0;
  flags text[] := '{}'; on_break timestamptz; device_pending boolean;
begin
  select * into strict r from public.attendance_records where id = target_id;
  select * into strict settings from public.attendance_settings;
  select coalesce(p.grace_minutes, settings.grace_minutes), coalesce(p.step_minutes, settings.step_minutes)
    into settings.grace_minutes, settings.step_minutes
    from (values (public.attendance_period_start(r.work_date))) d(start_date)
    left join public.attendance_periods p using (start_date);
  r_start := r.roster_start; r_end := r.roster_end; r_break := r.roster_break_minutes;
  if r_start is null then
    select * into shift from public.attendance_shifts s
      where s.staff_id = r.staff_id and s.store_id = r.store_id and s.work_date = r.work_date and s.published;
    if found then r_start := shift.start_time; r_end := shift.end_time; r_break := shift.break_minutes; end if;
  end if;
  t_in := date_trunc('minute', r.clock_in);
  t_out := date_trunc('minute', r.clock_out);
  t_end := coalesce(t_out, case when r.work_date = public.attendance_today() then greatest(t_in, date_trunc('minute', now())) end);
  s_start := (r.work_date + r_start) at time zone 'Australia/Brisbane';
  s_end := (r.work_date + r_end) at time zone 'Australia/Brisbane';
  t_paid := case when s_start > t_in and not r.early_approved then s_start else t_in end;
  if t_end is not null then t_paid := least(t_paid, t_end); end if;

  select coalesce(jsonb_agg(jsonb_build_object('start', b.started_at, 'end', b.ended_at) order by b.started_at), '[]'),
    max(b.started_at) filter (where b.ended_at is null),
    coalesce(sum(greatest(0, extract(epoch from date_trunc('minute', coalesce(b.ended_at, t_end)) - date_trunc('minute', b.started_at)) / 60)), 0),
    coalesce(sum(greatest(0, extract(epoch from least(date_trunc('minute', coalesce(b.ended_at, t_end)), t_end)
      - greatest(date_trunc('minute', b.started_at), t_paid)) / 60)), 0)
    into break_list, on_break, break_total, break_paid
    from public.attendance_breaks b where b.record_id = r.id;

  if t_end is not null then
    worked := greatest(0, (extract(epoch from t_end - t_paid) / 60)::integer - break_paid);
  else
    flags := flags || 'missing_out'::text;
  end if;
  if r_start is null then
    flags := flags || 'unrostered'::text;
  else
    raw_late := greatest(0, (extract(epoch from t_in - s_start) / 60)::integer);
    if t_out is not null then
      raw_early := greatest(0, (extract(epoch from s_end - t_out) / 60)::integer);
      if t_out > s_end + interval '15 minutes' then flags := flags || 'late_finish'::text; end if;
    end if;
    if t_in < s_start - make_interval(mins => settings.grace_minutes) and not r.early_approved then
      flags := flags || 'early_arrival'::text;
    end if;
    if break_total > r_break + settings.grace_minutes then flags := flags || 'long_break'::text; end if;
  end if;
  if t_out is not null and worked > 300 and break_total = 0 then flags := flags || 'no_break'::text; end if;
  if public.attendance_rounded(raw_late, settings.grace_minutes, settings.step_minutes) > 0 then flags := flags || 'late'::text; end if;
  if public.attendance_rounded(raw_early, settings.grace_minutes, settings.step_minutes) > 0 then flags := flags || 'early_leave'::text; end if;
  select r.reviewed_at is null and exists (
    select from public.attendance_devices d
    where (d.id = r.device_in_id and (d.approved_at is null or d.revoked_at < r.clock_in))
       or (d.id = r.device_out_id and (d.approved_at is null or d.revoked_at < r.clock_out))) into device_pending;
  if device_pending then flags := flags || 'device'::text; end if;

  return jsonb_build_object('id', r.id, 'staff_id', r.staff_id, 'store_id', r.store_id, 'work_date', r.work_date,
    'clock_in', r.clock_in, 'clock_out', r.clock_out, 'breaks', break_list, 'break_minutes', break_total,
    'on_break_since', case when r.clock_out is null then on_break end,
    'roster_start', to_char(r_start, 'HH24:MI'), 'roster_end', to_char(r_end, 'HH24:MI'),
    'worked_minutes', worked, 'late_actual', raw_late, 'late_minutes', public.attendance_rounded(raw_late, settings.grace_minutes, settings.step_minutes),
    'early_actual', raw_early, 'early_minutes', public.attendance_rounded(raw_early, settings.grace_minutes, settings.step_minutes),
    'early_approved', r.early_approved, 'needs_review', 'missing_out' = any(flags) or device_pending, 'flags', to_jsonb(flags));
end $$;

create or replace function public.attendance_period_target(target_staff_id bigint, period_start date)
returns integer language plpgsql stable set search_path = '' as $$
declare setting public.attendance_staff_settings%rowtype; target integer; days integer;
begin
  select * into setting from public.attendance_staff_settings where staff_id = target_staff_id;
  if coalesce(setting.has_target, true) then
    days := greatest(0, least(period_start + 13, coalesce(setting.ends_on, period_start + 13))
      - greatest(period_start, coalesce(setting.starts_on, period_start)) + 1);
    select round(coalesce(setting.target_minutes, s.default_target_minutes) * days / 14.0)::integer
      into target from public.attendance_settings s;
  end if;
  return target;
end $$;
revoke all on function public.attendance_period_target(bigint, date) from public, anon, authenticated;

update public.attendance_periods p set grace_minutes = s.grace_minutes, step_minutes = s.step_minutes,
  targets = (select coalesce(jsonb_object_agg(d.id, public.attendance_period_target(d.id, p.start_date)), '{}')
    from public.staff_directory d)
  from public.attendance_settings s;

create or replace function public.attendance_summary(target_staff_id bigint, period_start date, include_drafts boolean) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  today date := public.attendance_today();
  target integer; weeks jsonb; totals jsonb;
begin
  select (p.targets->>target_staff_id::text)::integer into target from public.attendance_periods p
    where p.start_date = period_start and p.targets is not null;
  if not found then
    target := public.attendance_period_target(target_staff_id, period_start);
  end if;
  with shifts as (
    select s.work_date, s.store_id, s.published,
      (extract(epoch from s.end_time - s.start_time) / 60)::integer - s.break_minutes as minutes,
      exists (select from public.attendance_stores e where e.store_id = s.store_id and e.enabled_on <= s.work_date) as tracked,
      (select r.id from public.attendance_records r where r.staff_id = s.staff_id and r.store_id = s.store_id and r.work_date = s.work_date) as record_id,
      (select r.clock_out is not null from public.attendance_records r where r.staff_id = s.staff_id and r.store_id = s.store_id and r.work_date = s.work_date) as finished,
      coalesce((select l.minutes from public.attendance_leave l where l.staff_id = s.staff_id and l.work_date = s.work_date), 0) as leave_minutes
    from public.attendance_shifts s
    where s.staff_id = target_staff_id and s.work_date between period_start and period_start + 13 and (s.published or include_drafts)
  ), daily as (
    -- Leave is recorded once per day, even if the person covers two shops.
    select work_date,
      array_agg(store_id order by store_id) filter (where published and not tracked and record_id is null) as estimated_stores,
      greatest(0, sum(minutes) filter (where published and not tracked and record_id is null) - max(leave_minutes)) as estimated,
      greatest(0, sum(minutes) filter (where not coalesce(finished, false)) - max(leave_minutes)) as remaining
    from shifts group by work_date
  ), records as (
    select r.work_date, r.clock_out, public.attendance_record_payload(r.id) as p
    from public.attendance_records r
    where r.staff_id = target_staff_id and r.work_date between period_start and period_start + 13
  ), week as (
    select w as n,
      (select coalesce(sum(minutes), 0) from shifts where work_date between period_start + w * 7 and period_start + w * 7 + 6) as rostered,
      (select coalesce(sum((p->>'worked_minutes')::integer), 0) from records
        where clock_out is not null and work_date between period_start + w * 7 and period_start + w * 7 + 6) as actual,
      (select coalesce(sum(minutes), 0) from public.attendance_leave where staff_id = target_staff_id and leave_type <> 'unpaid'
        and work_date between period_start + w * 7 and period_start + w * 7 + 6) as paid_leave,
      (select coalesce(sum(estimated), 0) from daily
        where work_date < today and work_date between period_start + w * 7 and period_start + w * 7 + 6) as untracked,
      (select coalesce(sum(remaining), 0) from daily
        where work_date >= today
          and work_date between period_start + w * 7 and period_start + w * 7 + 6) as upcoming,
      (select count(*) from shifts where tracked and published and work_date < today and record_id is null and leave_minutes = 0
        and work_date between period_start + w * 7 and period_start + w * 7 + 6) as absences
    from generate_series(0, 1) w
  )
  select jsonb_agg(jsonb_build_object('rostered', rostered, 'actual', actual, 'leave', paid_leave, 'untracked', untracked,
      'upcoming', upcoming, 'projected', actual + paid_leave + untracked + upcoming, 'absences', absences) order by n),
    jsonb_build_object('target', target, 'rostered', sum(rostered), 'actual', sum(actual), 'leave', sum(paid_leave),
      'untracked', sum(untracked), 'upcoming', sum(upcoming), 'projected', sum(actual + paid_leave + untracked + upcoming),
      'absences', sum(absences),
      'estimates', (select coalesce(jsonb_agg(jsonb_build_object('work_date', work_date,
        'store_ids', estimated_stores, 'minutes', estimated) order by work_date), '[]')
        from daily where work_date < today and estimated > 0),
      'late_count', (select count(*) from records where (p->>'late_minutes')::integer > 0),
      'late_minutes', (select coalesce(sum((p->>'late_minutes')::integer), 0) from records),
      'early_count', (select count(*) from records where (p->>'early_minutes')::integer > 0),
      'early_minutes', (select coalesce(sum((p->>'early_minutes')::integer), 0) from records),
      'review', (select count(*) from records where (p->>'needs_review')::boolean))
    into weeks, totals from week;
  return totals || jsonb_build_object('weeks', weeks, 'difference', (totals->>'projected')::integer - target);
end $$;

create or replace function public.admin_attendance(session_token text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  action_name text := payload->>'action'; today date := public.attendance_today();
  from_date date; day_value date; before_row jsonb; after_row jsonb; why text := left(trim(coalesce(payload->>'reason', '')), 300);
  rid bigint := nullif(payload->>'id', '')::bigint; who bigint := nullif(payload->>'staff_id', '')::bigint;
  sid bigint := nullif(payload->>'store_id', '')::bigint;
  shift public.attendance_shifts%rowtype; rec public.attendance_records%rowtype; affected integer := 0; skipped integer := 0;
  t_in timestamptz; t_out timestamptz; b jsonb; b_start timestamptz; b_end timestamptz; previous_end timestamptz;
begin
  if public.is_valid_admin_session(session_token) is not true then raise exception 'Invalid admin session'; end if;

  if action_name = 'load' then
    from_date := public.attendance_period_start(coalesce(nullif(payload->>'date', '')::date, today));
    return jsonb_build_object('ok', true, 'today', today, 'start', from_date,
      'locked_at', (select locked_at from public.attendance_periods p where p.start_date = from_date),
      'pending_email', (select coalesce(jsonb_agg(p.name order by p.name), '[]') from public.attendance_roster_pending() p),
      'settings', (select to_jsonb(s) - 'id' from public.attendance_settings s),
      'stores', (select jsonb_agg(jsonb_build_object('id', l.id, 'code', l.store_code, 'name', l.store_name, 'enabled_on', e.enabled_on,
          'hours', (select coalesce(jsonb_object_agg(h.weekday, jsonb_build_object('open', to_char(h.open_time, 'HH24:MI'), 'close', to_char(h.close_time, 'HH24:MI'))), '{}')
            from public.attendance_store_hours h where h.store_id = l.id))
          order by e.enabled_on is null, l.sort_order)
        from public.store_locations l left join public.attendance_stores e on e.store_id = l.id
        where l.active and not l.is_test and l.store_code <> 'warehouse'),
      'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.display_name, 'active', s.active and s.deleted_at is null,
          'has_email', trim(coalesce(s.email, '')) <> '',
          'store_ids', (select coalesce(jsonb_agg(a.store_id), '[]') from public.staff_store_assignments a where a.staff_id = s.id),
          'has_target', coalesce(c.has_target, true), 'target_minutes', c.target_minutes, 'starts_on', c.starts_on, 'ends_on', c.ends_on,
          'summary', public.attendance_summary(s.id, from_date, true),
          'published_summary', case when exists (select from public.attendance_shifts sh where sh.staff_id = s.id
            and sh.work_date between from_date and from_date + 13 and not sh.published)
            then public.attendance_summary(s.id, from_date, false) end) order by s.display_name), '[]')
        from public.staff_directory s left join public.attendance_staff_settings c on c.staff_id = s.id
        where lower(trim(coalesce(s.email, ''))) <> 'techm8contact@gmail.com' and ((s.active and s.deleted_at is null)
          or exists (select from public.attendance_shifts sh where sh.staff_id = s.id and sh.work_date between from_date and from_date + 13)
          or exists (select from public.attendance_leave lv where lv.staff_id = s.id and lv.work_date between from_date and from_date + 13)
          or exists (select from public.attendance_records r where r.staff_id = s.id and r.work_date between from_date and from_date + 13))),
      'shifts', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'staff_id', staff_id, 'store_id', store_id, 'work_date', work_date,
          'start', to_char(start_time, 'HH24:MI'), 'end', to_char(end_time, 'HH24:MI'), 'break_minutes', break_minutes, 'note', note, 'published', published, 'updated_at', updated_at)), '[]')
        from public.attendance_shifts where work_date between from_date and from_date + 13),
      'leave', (select coalesce(jsonb_agg(to_jsonb(l)), '[]') from public.attendance_leave l where l.work_date between from_date and from_date + 13),
      'records', (select coalesce(jsonb_agg(public.attendance_record_payload(r.id) order by r.work_date, r.clock_in), '[]')
        from public.attendance_records r where r.work_date between from_date and from_date + 13),
      'devices', (select coalesce(jsonb_agg(to_jsonb(d) - 'token_digest' order by d.approved_at is not null, d.created_at desc), '[]') from public.attendance_devices d),
      'audit', (select coalesce(jsonb_agg(to_jsonb(x) order by x.happened_at desc, x.id desc), '[]') from (
        select a.id, a.happened_at, a.actor, a.action, a.staff_id, a.work_date, a.before_data, a.after_data, a.reason
        from public.attendance_audit a where a.work_date between from_date and from_date + 13 or a.work_date is null
        order by a.happened_at desc, a.id desc limit 150) x));
  end if;

  perform pg_catalog.pg_advisory_xact_lock(724018, 1);
  if action_name in ('publish', 'copy_week') then
    from_date := (payload->>'week_start')::date;
    if extract(isodow from from_date) is distinct from 1 then raise exception 'Select a week starting on Monday.'; end if;
    perform public.attendance_assert_unlocked(from_date);
    perform public.attendance_assert_unlocked(from_date + 6);
  end if;
  if action_name in ('save_shift','delete_shift') and rid is not null then
    select * into shift from public.attendance_shifts where id = rid for update;
    if not found then raise exception 'This shift was already removed. Reload the page.'; end if;
    perform public.attendance_assert_unlocked(shift.work_date);
    if action_name = 'save_shift' and (who,sid,(payload->>'work_date')::date)
        is distinct from (shift.staff_id,shift.store_id,shift.work_date) then
      raise exception 'Remove the old shift before assigning another person, day or store.';
    end if;
    if payload ? 'expected_at' and shift.updated_at is distinct from (payload->>'expected_at')::timestamptz then
      raise exception 'This shift changed. Refresh the roster and check it before editing.';
    end if;
  end if;
  if action_name = 'save_shift' then
    day_value := (payload->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
    perform pg_catalog.pg_advisory_xact_lock(724019, who::integer);
    if not public.attendance_can_schedule(who, sid, day_value) then
      raise exception 'This staff member is inactive, outside their employment dates or not assigned to that store.';
    end if;
    if exists (select from public.attendance_leave where staff_id = who and work_date = day_value)
        and (payload->>'confirm_leave')::boolean is not true then
      raise exception 'Leave is recorded on this day. Review it before saving a shift.';
    end if;
    if (payload->>'end')::time <= (payload->>'start')::time then raise exception 'The end time must be after the start time.'; end if;
    if (payload->>'end')::time - (payload->>'start')::time <= make_interval(mins => (payload->>'break_minutes')::integer) then
      raise exception 'The break is longer than the shift.';
    end if;
    if exists (select from public.attendance_shifts s where s.staff_id = who and s.work_date = day_value and s.id is distinct from rid
        and (s.store_id = sid or (s.start_time < (payload->>'end')::time and s.end_time > (payload->>'start')::time))) then
      raise exception 'This staff member already has an overlapping shift that day.';
    end if;
    if rid is null then
      insert into public.attendance_shifts (staff_id, store_id, work_date, start_time, end_time, break_minutes, note)
        values (who, sid, day_value, (payload->>'start')::time, (payload->>'end')::time, (payload->>'break_minutes')::integer, left(trim(coalesce(payload->>'note', '')), 200))
        returning to_jsonb(attendance_shifts) into after_row;
    else
      before_row := to_jsonb(shift);
      update public.attendance_shifts set staff_id = who, store_id = sid, work_date = day_value, start_time = (payload->>'start')::time,
        end_time = (payload->>'end')::time, break_minutes = (payload->>'break_minutes')::integer,
        note = left(trim(coalesce(payload->>'note', '')), 200), updated_at = now()
        where id = rid returning to_jsonb(attendance_shifts) into after_row;
    end if;
  elsif action_name = 'delete_shift' then
    delete from public.attendance_shifts where id = rid returning to_jsonb(attendance_shifts) into before_row;
    if before_row is null then raise exception 'This shift was already removed. Reload the page.'; end if;
    who := (before_row->>'staff_id')::bigint; day_value := (before_row->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
  elsif action_name = 'copy_week' then
    for shift in select s.* from public.attendance_shifts s
        where s.store_id = sid and s.work_date between from_date - 7 and from_date - 1 order by s.staff_id, s.work_date loop
      perform pg_catalog.pg_advisory_xact_lock(724019, shift.staff_id::integer);
      if not public.attendance_can_schedule(shift.staff_id, sid, shift.work_date + 7)
        or exists (select from public.attendance_leave l where l.staff_id = shift.staff_id and l.work_date = shift.work_date + 7)
        or not exists (select from public.attendance_store_hours h where h.store_id = sid and h.weekday = extract(isodow from shift.work_date))
        or exists (select from public.attendance_shifts s
          where s.staff_id = shift.staff_id and s.work_date = shift.work_date + 7
            and (s.store_id = sid or (s.start_time < shift.end_time and s.end_time > shift.start_time))) then
        skipped := skipped + 1;
      else
        insert into public.attendance_shifts (staff_id, store_id, work_date, start_time, end_time, break_minutes, note)
          values (shift.staff_id, sid, shift.work_date + 7, shift.start_time, shift.end_time, shift.break_minutes, shift.note);
        affected := affected + 1;
      end if;
    end loop;
    day_value := from_date; after_row := jsonb_build_object('store_id', sid, 'copied', affected, 'skipped', skipped);
  elsif action_name = 'publish' then
    if payload ? 'expected_drafts' and payload->'expected_drafts' is distinct from (
        select coalesce(jsonb_object_agg(s.id, s.updated_at), '{}') from public.attendance_shifts s
        where s.store_id = sid and s.work_date between from_date and from_date + 6 and not s.published) then
      raise exception 'Drafts changed. Refresh the roster before publishing.';
    end if;
    if exists (select from public.attendance_shifts s where s.store_id = sid and s.work_date between from_date and from_date + 6
        and not s.published and not public.attendance_can_schedule(s.staff_id, sid, s.work_date)) then
      raise exception 'Check staff assignments and employment dates. Remove any ineligible drafts before publishing.';
    end if;
    update public.attendance_shifts set published = true, updated_at = now()
      where store_id = sid and work_date between from_date and from_date + 6 and not published;
    get diagnostics affected = row_count;
    day_value := from_date; after_row := jsonb_build_object('store_id', sid, 'published', affected);
  elsif action_name = 'save_leave' then
    day_value := (payload->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
    select to_jsonb(l) into before_row from public.attendance_leave l where staff_id = who and work_date = day_value;
    if payload ? 'expected_at' and (before_row->>'updated_at')::timestamptz is distinct from (payload->>'expected_at')::timestamptz then
      raise exception 'Leave changed. Refresh the roster before editing.';
    end if;
    if exists (select from public.attendance_shifts where staff_id = who and work_date = day_value)
        and (payload->>'confirm_leave')::boolean is not true then
      raise exception 'This day already has shifts. Check the shifts before adding leave.';
    end if;
    insert into public.attendance_leave as l (staff_id, work_date, leave_type, minutes)
      values (who, day_value, payload->>'leave_type', (payload->>'minutes')::integer)
      on conflict (staff_id, work_date) do update set leave_type = excluded.leave_type, minutes = excluded.minutes, updated_at = now()
      returning to_jsonb(l) into after_row;
  elsif action_name = 'delete_leave' then
    delete from public.attendance_leave where id = rid returning to_jsonb(attendance_leave) into before_row;
    if payload ? 'expected_at' and (before_row->>'updated_at')::timestamptz is distinct from (payload->>'expected_at')::timestamptz then
      raise exception 'Leave changed. Refresh the roster before removing it.';
    end if;
    if before_row is null then raise exception 'This leave was already removed. Reload the page.'; end if;
    who := (before_row->>'staff_id')::bigint; day_value := (before_row->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
  elsif action_name in ('save_record', 'delete_record') then
    if why = '' then raise exception 'Enter a reason for this change.'; end if;
    if rid is not null then
      select staff_id into who from public.attendance_records where id = rid;
      perform pg_catalog.pg_advisory_xact_lock(724019, who::integer);
      select * into rec from public.attendance_records where id = rid for update;
      if not found then raise exception 'This record was already removed. Reload the page.'; end if;
      before_row := public.attendance_record_payload(rid);
      -- Compare the original punches, not running totals which change every minute.
      if payload ? 'expected_record' and exists (
        select from unnest(array['clock_in','clock_out','breaks','early_approved','roster_start','roster_end']) k
        where before_row->k is distinct from payload->'expected_record'->k
      ) then raise exception 'These times changed. Refresh the timesheet before editing.'; end if;
      who := rec.staff_id; sid := rec.store_id; day_value := rec.work_date;
    else
      day_value := (payload->>'work_date')::date;
      perform pg_catalog.pg_advisory_xact_lock(724019, who::integer);
    end if;
    perform public.attendance_assert_unlocked(day_value);
    if action_name = 'delete_record' then
      delete from public.attendance_records where id = rid;
    else
      if not exists (select from public.attendance_stores e where e.store_id = sid and e.enabled_on <= day_value) then
        raise exception 'That store does not record attendance on this date.';
      end if;
      t_in := (day_value + (payload->>'clock_in')::time) at time zone 'Australia/Brisbane';
      t_out := (day_value + nullif(payload->>'clock_out', '')::time) at time zone 'Australia/Brisbane';
      if day_value > today or t_in is null or t_in > now() or t_out > now() then raise exception 'Times cannot be empty or in the future.'; end if;
      if (t_in at time zone 'Australia/Brisbane')::date <> day_value or (t_out at time zone 'Australia/Brisbane')::date <> day_value then
        raise exception 'Times must fall on the selected day.';
      end if;
      if t_out is null and day_value < today then raise exception 'Enter the finish time.'; end if;
      if t_out <= t_in then raise exception 'The finish time must be after the start time.'; end if;
      if rid is null then
        if exists (select from public.attendance_records r where r.staff_id = who and r.store_id = sid and r.work_date = day_value) then
          raise exception 'A record already exists for that day. Edit it instead.';
        end if;
        select * into shift from public.attendance_shifts s where s.staff_id = who and s.store_id = sid and s.work_date = day_value and s.published;
        insert into public.attendance_records (staff_id, store_id, work_date, clock_in, clock_out, roster_start, roster_end, roster_break_minutes, early_approved, reviewed_at)
          values (who, sid, day_value, t_in, t_out, shift.start_time, shift.end_time, shift.break_minutes, coalesce((payload->>'early_approved')::boolean, false), now())
          returning id into rid;
      else
        update public.attendance_records set clock_in = t_in, clock_out = t_out,
          early_approved = coalesce((payload->>'early_approved')::boolean, false), reviewed_at = now() where id = rid;
        if coalesce((payload->>'use_current_roster')::boolean, false) then
          update public.attendance_records r set (roster_start, roster_end, roster_break_minutes) =
            (select s.start_time, s.end_time, s.break_minutes from public.attendance_shifts s
              where s.staff_id = who and s.store_id = sid and s.work_date = day_value and s.published) where r.id = rid;
        end if;
        delete from public.attendance_breaks where record_id = rid;
      end if;
      previous_end := t_in;
      for b in select value from jsonb_array_elements(coalesce(payload->'breaks', '[]')) order by value->>'start' loop
        b_start := (day_value + (b->>'start')::time) at time zone 'Australia/Brisbane';
        b_end := (day_value + nullif(b->>'end', '')::time) at time zone 'Australia/Brisbane';
        if b_start is null or b_start < previous_end or b_start > now() or b_end < b_start or b_end > coalesce(t_out, now())
          or (b_end is null and t_out is not null) then raise exception 'Check the break times. They must be inside the shift and not overlap.'; end if;
        insert into public.attendance_breaks (record_id, started_at, ended_at) values (rid, b_start, b_end);
        previous_end := coalesce(b_end, 'infinity');
      end loop;
      if exists (select from public.attendance_records r where r.staff_id = who and r.work_date = day_value and r.id <> rid
          and r.clock_in < coalesce(t_out, 'infinity') and coalesce(r.clock_out, 'infinity') > t_in) then
        raise exception 'These times overlap a record at another store.';
      end if;
      after_row := public.attendance_record_payload(rid);
    end if;
  elsif action_name = 'save_staff' then
    select to_jsonb(c) into before_row from public.attendance_staff_settings c where staff_id = who;
    insert into public.attendance_staff_settings as c (staff_id, has_target, target_minutes, starts_on, ends_on)
      values (who, (payload->>'has_target')::boolean, nullif(payload->>'target_minutes', '')::integer,
        nullif(payload->>'starts_on', '')::date, nullif(payload->>'ends_on', '')::date)
      on conflict (staff_id) do update set has_target = excluded.has_target, target_minutes = excluded.target_minutes,
        starts_on = excluded.starts_on, ends_on = excluded.ends_on, updated_at = now()
      returning to_jsonb(c) into after_row;
  elsif action_name = 'save_settings' then
    select to_jsonb(s) into before_row from public.attendance_settings s for update;
    if extract(isodow from (payload->>'cycle_anchor')::date) <> 1 then raise exception 'The cycle must start on a Monday.'; end if;
    if ((payload->>'cycle_anchor')::date - (before_row->>'cycle_anchor')::date) % 14 <> 0 and exists (select from public.attendance_periods) then
      raise exception 'Unlock every locked fortnight before moving the cycle.';
    end if;
    update public.attendance_settings s set cycle_anchor = (payload->>'cycle_anchor')::date,
      default_target_minutes = (payload->>'default_target_minutes')::integer, grace_minutes = (payload->>'grace_minutes')::integer,
      step_minutes = (payload->>'step_minutes')::integer, week_alert_minutes = (payload->>'week_alert_minutes')::integer, updated_at = now()
      where s.id returning to_jsonb(s) into after_row;
  elsif action_name = 'save_hours' then
    if not exists (select from public.store_locations l where l.id = sid) then raise exception 'Store not found'; end if;
    if jsonb_typeof(payload->'hours') is distinct from 'object' then raise exception 'Supply opening hours.'; end if;
    select jsonb_object_agg(h.weekday, to_jsonb(h) - 'store_id' - 'weekday') into before_row from public.attendance_store_hours h where h.store_id = sid;
    delete from public.attendance_store_hours where store_id = sid;
    -- A day without hours is a day the store is closed.
    insert into public.attendance_store_hours (store_id, weekday, open_time, close_time)
      select sid, d.key::integer, (d.value->>'open')::time, (d.value->>'close')::time from jsonb_each(payload->'hours') d;
    after_row := payload->'hours';
  elsif action_name in ('approve_device', 'revoke_device') then
    select to_jsonb(d) - 'token_digest' into before_row from public.attendance_devices d where id = rid;
    if before_row is null then raise exception 'Device not found'; end if;
    update public.attendance_devices d set
      label = case when action_name = 'approve_device' then left(trim(coalesce(payload->>'label', '')), 60) else label end,
      approved_at = case when action_name = 'approve_device' then coalesce(approved_at, now()) else approved_at end,
      revoked_at = case when action_name = 'revoke_device' then now() end
      where d.id = rid returning to_jsonb(d) - 'token_digest' into after_row;
  elsif action_name = 'lock' then
    from_date := public.attendance_period_start((payload->>'date')::date);
    if from_date + 13 >= today then raise exception 'This fortnight has not finished yet.'; end if;
    if exists (select from public.attendance_records r where r.work_date between from_date and from_date + 13
        and (public.attendance_record_payload(r.id)->>'needs_review')::boolean) then
      raise exception 'Resolve every record that needs review before locking.';
    end if;
    insert into public.attendance_periods (start_date, grace_minutes, step_minutes, targets)
      select from_date, s.grace_minutes, s.step_minutes,
        (select coalesce(jsonb_object_agg(d.id, public.attendance_period_target(d.id, from_date)), '{}') from public.staff_directory d)
      from public.attendance_settings s where s.id on conflict do nothing;
    day_value := from_date;
  elsif action_name = 'unlock' then
    if why = '' then raise exception 'Enter a reason for this change.'; end if;
    from_date := public.attendance_period_start((payload->>'date')::date);
    delete from public.attendance_periods p where p.start_date = from_date;
    day_value := from_date;
  else
    raise exception 'Unknown attendance action';
  end if;

  insert into public.attendance_audit (actor, action, staff_id, work_date, before_data, after_data, reason)
    values ('Admin', action_name, who, day_value, before_row, after_row, why);
  return jsonb_build_object('ok', true, 'id', rid, 'affected', affected, 'skipped', skipped);
end $$;

-- Keep the notice until staff open the period that actually changed.
alter table public.attendance_roster_notices add column unread_dates date[] not null default '{}';
update public.attendance_roster_notices n set unread_dates = coalesce((
  select array_agg(distinct s.work_date) from public.attendance_shifts s where s.staff_id = n.staff_id
    and s.published and s.work_date >= public.attendance_today()), array[public.attendance_today()])
where changed_at > coalesce(seen_at, '-infinity');

create or replace function public.attendance_note_roster_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare who bigint; day_changed date;
begin
  if tg_op = 'UPDATE' and (old.published,old.start_time,old.end_time,old.break_minutes,old.note,old.staff_id,old.store_id,old.work_date)
      is not distinct from (new.published,new.start_time,new.end_time,new.break_minutes,new.note,new.staff_id,new.store_id,new.work_date)
      then return null; end if;
  if tg_op <> 'DELETE' and new.published then who := new.staff_id; day_changed := new.work_date;
  elsif tg_op <> 'INSERT' and old.published then who := old.staff_id; day_changed := old.work_date;
  else return null; end if;
  if day_changed < public.attendance_today() then return null; end if;
  insert into public.attendance_roster_notices as n (staff_id, unread_dates) values (who, array[day_changed])
    on conflict (staff_id) do update set changed_at = clock_timestamp(),
      unread_dates = array_append(array_remove(n.unread_dates, day_changed), day_changed);
  return null;
end $$;

create or replace function public.attendance_my_hours(target_staff_id bigint, period_offset integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date := public.attendance_today();
  anchor date := public.attendance_period_start(today);
  from_date date; last_offset integer; changes integer[];
begin
  perform 1 from public.attendance_roster_notices where staff_id = target_staff_id for update;
  select greatest(1, (max(d) - anchor) / 14) into last_offset from (
    select work_date as d from public.attendance_shifts where staff_id = target_staff_id and published
    union all select work_date from public.attendance_leave where staff_id = target_staff_id
    union all select unnest(unread_dates) from public.attendance_roster_notices where staff_id = target_staff_id
  ) dates;
  from_date := anchor + 14 * greatest(-26, least(last_offset, coalesce(period_offset, 0)));
  update public.attendance_roster_notices n set unread_dates = array(
    select d from unnest(n.unread_dates) d where d >= today and d not between from_date and from_date + 13
  ) where staff_id = target_staff_id;
  update public.attendance_roster_notices set seen_at = clock_timestamp()
    where staff_id = target_staff_id and cardinality(unread_dates) = 0 and changed_at > coalesce(seen_at, '-infinity');
  select array_agg(distinct (d - anchor) / 14 order by (d - anchor) / 14) into changes
    from public.attendance_roster_notices n cross join lateral unnest(n.unread_dates) d where n.staff_id = target_staff_id;
  return jsonb_build_object('ok', true, 'start', from_date, 'today', today,
    'last_offset', last_offset, 'offset', (from_date - anchor) / 14, 'unread_offsets', coalesce(changes, '{}'),
    'summary', public.attendance_summary(target_staff_id, from_date, false),
    'shifts', (select coalesce(jsonb_agg(jsonb_build_object('work_date', s.work_date, 'store', l.store_name,
        'start', to_char(s.start_time, 'HH24:MI'), 'end', to_char(s.end_time, 'HH24:MI'), 'break_minutes', s.break_minutes, 'note', s.note)
        order by s.work_date, s.start_time), '[]')
      from public.attendance_shifts s join public.store_locations l on l.id = s.store_id
      where s.staff_id = target_staff_id and s.published and s.work_date between from_date and from_date + 13),
    'records', (select coalesce(jsonb_agg(public.attendance_record_payload(r.id) || jsonb_build_object('store', l.store_name)
        order by r.work_date, r.clock_in), '[]')
      from public.attendance_records r join public.store_locations l on l.id = r.store_id
      where r.staff_id = target_staff_id and r.work_date between from_date and from_date + 13),
    'leave', (select coalesce(jsonb_agg(jsonb_build_object('work_date', work_date, 'type', leave_type, 'minutes', minutes) order by work_date), '[]')
      from public.attendance_leave where staff_id = target_staff_id and work_date between from_date and from_date + 13));
end $$;

create or replace function public.attendance_roster_mail(session_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_valid_admin_session(session_token) is not true then raise exception 'Invalid admin session'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('staff_id', p.staff_id, 'name', p.name, 'email', p.email, 'changed_at', p.changed_at,
      'shifts', (select coalesce(jsonb_agg(jsonb_build_object('date', s.work_date, 'start', to_char(s.start_time, 'HH24:MI'), 'end', to_char(s.end_time, 'HH24:MI'),
          'break_minutes', s.break_minutes, 'store', l.store_name, 'note', s.note) order by s.work_date, s.start_time), '[]')
        from public.attendance_shifts s join public.store_locations l on l.id = s.store_id
        where s.staff_id = p.staff_id and s.published and s.work_date >= public.attendance_today()))), '[]')
    from public.attendance_roster_pending() p);
end $$;

-- Stores the version that was emailed, so a change made while sending stays pending.
create or replace function public.attendance_roster_mailed(session_token text, target_staff_id bigint, sent_version timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_valid_admin_session(session_token) is not true then raise exception 'Invalid admin session'; end if;
  update public.attendance_roster_notices set emailed_at = sent_version where staff_id = target_staff_id
    and sent_version <= changed_at and sent_version > coalesce(emailed_at, '-infinity');
  if not found then return; end if;
  insert into public.attendance_audit (actor, action, staff_id) values ('Admin', 'email_roster', target_staff_id);
end $$;

notify pgrst, 'reload schema';
