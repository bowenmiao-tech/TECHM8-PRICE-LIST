-- Store opening hours as the default shift, a roster page for staff, and notices when a roster is published or changed.

create table public.attendance_store_hours (
  store_id bigint not null references public.store_locations(id) on delete restrict,
  weekday integer not null check (weekday between 1 and 7), -- ISO: Monday is 1. No row means closed.
  open_time time not null,
  close_time time not null,
  primary key (store_id, weekday),
  check (close_time > open_time)
);

-- Copied from each store's Google listing on 2026-12-28. Editable in Staff Schedule > Settings.
insert into public.attendance_store_hours (store_id, weekday, open_time, close_time)
select l.id, d.weekday, split_part(d.hours, '-', 1)::time, split_part(d.hours, '-', 2)::time
from (values
  ('booval',     array['09:00-17:00','09:00-17:00','09:00-17:00','09:00-18:00','09:00-17:00','09:00-16:00','10:00-16:00']),
  ('brassall',   array['09:00-17:00','09:00-17:30','09:00-17:30','09:00-17:30','09:00-17:30','09:00-16:30']),
  ('toowong',    array['09:00-18:00','09:00-18:00','09:00-18:00','09:00-20:00','09:00-18:00','09:00-17:00','10:00-16:00']),
  ('fairfield',  array['09:00-18:00','09:00-18:00','09:00-18:00','09:00-19:00','09:00-18:00','09:00-17:00','10:00-16:00']),
  ('parkridge',  array['09:00-18:00','09:00-18:00','09:00-18:00','09:00-20:00','09:00-18:00','09:00-17:00','10:00-16:00']),
  ('northlakes', array['09:00-17:30','09:00-17:30','09:00-17:30','09:00-19:00','09:00-17:30','09:00-17:00','10:00-16:00'])
) as v(code, week)
join public.store_locations l on l.store_code = v.code
cross join lateral unnest(v.week) with ordinality as d(hours, weekday);

-- One row per person: when their published roster last changed, was emailed, and was opened.
create table public.attendance_roster_notices (
  staff_id bigint primary key references public.staff_directory(id) on delete cascade,
  changed_at timestamptz not null default clock_timestamp(),
  emailed_at timestamptz,
  seen_at timestamptz
);

alter table public.attendance_store_hours enable row level security;
alter table public.attendance_roster_notices enable row level security;
revoke all on public.attendance_store_hours, public.attendance_roster_notices from public, anon, authenticated;

-- Only upcoming published shifts matter to staff; drafts and past corrections stay silent.
create or replace function public.attendance_note_roster_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare old_live boolean := false; new_live boolean := false; who bigint;
begin
  if tg_op <> 'INSERT' then old_live := old.published and old.work_date >= public.attendance_today(); end if;
  if tg_op <> 'DELETE' then new_live := new.published and new.work_date >= public.attendance_today(); end if;
  if not (old_live or new_live) then return null; end if;
  if tg_op = 'UPDATE' and old_live and new_live and (old.staff_id, old.store_id, old.work_date, old.start_time, old.end_time, old.break_minutes, old.note)
      is not distinct from (new.staff_id, new.store_id, new.work_date, new.start_time, new.end_time, new.break_minutes, new.note) then return null; end if;
  if tg_op = 'DELETE' then who := old.staff_id; else who := new.staff_id; end if;
  insert into public.attendance_roster_notices as n (staff_id) values (who)
    on conflict (staff_id) do update set changed_at = clock_timestamp();
  return null;
end $$;
create trigger attendance_shifts_notice after insert or update or delete on public.attendance_shifts
  for each row execute function public.attendance_note_roster_change();

create or replace function public.attendance_roster_pending() returns table (staff_id bigint, name text, email text, changed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.display_name, lower(trim(s.email)), n.changed_at
  from public.attendance_roster_notices n join public.staff_directory s on s.id = n.staff_id
  where n.changed_at > coalesce(n.emailed_at, '-infinity') and s.active and s.deleted_at is null and trim(coalesce(s.email, '')) <> ''
$$;

create or replace function public.attendance_my_hours(target_staff_id bigint, period_offset integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date := public.attendance_today();
  from_date date := public.attendance_period_start(today) + 14 * greatest(-26, least(1, coalesce(period_offset, 0)));
begin
  update public.attendance_roster_notices set seen_at = clock_timestamp() where staff_id = target_staff_id;
  return jsonb_build_object('ok', true, 'start', from_date, 'today', today,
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

-- The phone page: a staff login, and only that person's own roster and hours.
create or replace function public.my_attendance(session_token text, period_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare who jsonb := public.verify_staff_session(session_token);
begin
  if not coalesce((who->>'ok')::boolean, false) then raise exception 'Your login has expired. Sign in again.'; end if;
  return public.attendance_my_hours((who->>'staff_id')::bigint, period_offset) || jsonb_build_object('name', who->>'staff_name');
end $$;

-- Used only by the roster email function. Everyone whose roster changed since their last email.
create or replace function public.attendance_roster_mail(session_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_valid_admin_session(session_token) then raise exception 'Invalid admin session'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('staff_id', p.staff_id, 'name', p.name, 'email', p.email, 'changed_at', p.changed_at,
      'shifts', (select coalesce(jsonb_agg(jsonb_build_object('date', s.work_date, 'start', to_char(s.start_time, 'HH24:MI'), 'end', to_char(s.end_time, 'HH24:MI'),
          'break_minutes', s.break_minutes, 'store', l.store_name, 'note', s.note) order by s.work_date, s.start_time), '[]')
        from public.attendance_shifts s join public.store_locations l on l.id = s.store_id
        where s.staff_id = p.staff_id and s.published and s.work_date between public.attendance_today() and public.attendance_today() + 41))), '[]')
    from public.attendance_roster_pending() p);
end $$;

-- Stores the version that was emailed, so a change made while sending stays pending.
create or replace function public.attendance_roster_mailed(session_token text, target_staff_id bigint, sent_version timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_valid_admin_session(session_token) then raise exception 'Invalid admin session'; end if;
  update public.attendance_roster_notices set emailed_at = sent_version where staff_id = target_staff_id;
  insert into public.attendance_audit (actor, action, staff_id) values ('Admin', 'email_roster', target_staff_id);
end $$;

create or replace function public.pos_attendance(session_token text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor jsonb; sid bigint; actor_id bigint; person public.staff_directory%rowtype;
  today date := public.attendance_today(); right_now timestamptz := clock_timestamp();
  action_name text := payload->>'action'; pin_result jsonb; device bigint;
  rec public.attendance_records%rowtype; other public.attendance_records%rowtype; shift public.attendance_shifts%rowtype;
  before_state text; event_name text; admin_email constant text := 'techm8contact@gmail.com';
begin
  actor := public.pos_authorized_actor(session_token, payload->>'store_code', payload->>'staff_name');
  sid := (actor->>'store_id')::bigint;
  actor_id := (actor->>'staff_id')::bigint;
  if not exists (select from public.attendance_stores e where e.store_id = sid and e.enabled_on <= today) then
    return jsonb_build_object('ok', true, 'enabled', false);
  end if;

  if action_name = 'my_hours' then
    return public.attendance_my_hours(actor_id, coalesce((payload->>'offset')::integer, 0)) || '{"enabled":true}';
  end if;

  if action_name in ('arrive', 'break_start', 'clock_out') then
    select * into person from public.staff_directory s
      where s.active and s.deleted_at is null
        and lower(trim(s.display_name)) = lower(trim(coalesce(nullif(payload->>'target_name', ''), actor->>'staff_name')))
        and (public.staff_has_store_access(s.id, sid) or s.id = actor_id) limit 1;
    if not found then raise exception 'This staff member is not assigned to this store.'; end if;
    if lower(trim(coalesce(person.email, ''))) = admin_email then
      return jsonb_build_object('ok', true, 'enabled', true, 'exempt', true);
    end if;
    -- Your own break and finish need no PIN; starting, returning or acting for a colleague does.
    if action_name = 'arrive' or person.id <> actor_id then
      pin_result := public.verify_staff_pin(session_token, person.display_name, payload->>'pin');
      if not coalesce((pin_result->>'ok')::boolean, false) then return pin_result || '{"enabled":true}'; end if;
    end if;
    perform pg_catalog.pg_advisory_xact_lock(724019, person.id::integer);
    perform public.attendance_assert_unlocked(today);
    device := public.attendance_device(payload->>'device_token', sid, person.display_name);
    before_state := public.attendance_state(person.id, sid)->>'state';
    select * into rec from public.attendance_records where staff_id = person.id and store_id = sid and work_date = today;

    if action_name = 'arrive' then
      select * into other from public.attendance_records r
        where r.staff_id = person.id and r.store_id <> sid and r.work_date = today and r.clock_out is null limit 1;
      if other.id is not null then
        if payload->>'confirm' is distinct from 'transfer' then
          return jsonb_build_object('ok', true, 'enabled', true, 'needs_confirm', 'transfer', 'staff_name', person.display_name,
            'other_store', (select store_name from public.store_locations where id = other.store_id));
        end if;
        perform public.attendance_finish(other.id, right_now, device);
        insert into public.attendance_audit (actor, action, staff_id, work_date, after_data)
          values (person.display_name, 'transfer_out', person.id, today, public.attendance_record_payload(other.id));
      end if;
      if before_state = 'none' then
        select * into shift from public.attendance_shifts s
          where s.staff_id = person.id and s.store_id = sid and s.work_date = today and s.published;
        insert into public.attendance_records (staff_id, store_id, work_date, clock_in, roster_start, roster_end, roster_break_minutes, device_in_id)
          values (person.id, sid, today, right_now, shift.start_time, shift.end_time, shift.break_minutes, device) returning * into rec;
        event_name := 'clock_in';
      elsif before_state = 'break' then
        update public.attendance_breaks set ended_at = right_now where record_id = rec.id and ended_at is null;
        event_name := 'break_end';
      elsif before_state = 'ended' then
        if coalesce(payload->>'confirm', '') not in ('resume', 'transfer') then
          return jsonb_build_object('ok', true, 'enabled', true, 'needs_confirm', 'resume', 'staff_name', person.display_name,
            'clock_out', rec.clock_out);
        end if;
        -- A quick mis-tap costs nothing; a real absence becomes unpaid time.
        if right_now - rec.clock_out > interval '5 minutes' then
          insert into public.attendance_breaks (record_id, started_at, ended_at) values (rec.id, rec.clock_out, right_now);
        end if;
        update public.attendance_records set clock_out = null, device_out_id = null where id = rec.id;
        event_name := 'resume';
      end if;
    elsif action_name = 'break_start' then
      if before_state = 'working' then
        insert into public.attendance_breaks (record_id, started_at) values (rec.id, right_now);
        event_name := 'break_start';
      elsif before_state <> 'break' then
        raise exception 'Start work with your PIN before taking a break.';
      end if;
    else
      if before_state in ('working', 'break') then
        perform public.attendance_finish(rec.id, right_now, device);
        event_name := 'clock_out';
      elsif before_state = 'none' then
        raise exception 'There is no work start for today. Enter your PIN first.';
      end if;
    end if;
    if event_name is not null then
      insert into public.attendance_audit (actor, action, staff_id, work_date, after_data)
        values (person.display_name, event_name, person.id, today, public.attendance_record_payload(rec.id));
    end if;
  elsif action_name is distinct from 'status' then
    raise exception 'Unknown attendance action';
  end if;

  return jsonb_build_object('ok', true, 'enabled', true, 'today', today, 'now', right_now, 'event', event_name,
    'exempt', lower(coalesce(actor->>'staff_email', '')) = admin_email,
    'me', public.attendance_state(actor_id, sid) || jsonb_build_object('name', actor->>'staff_name',
      'roster_changed', exists (select from public.attendance_roster_notices n where n.staff_id = actor_id and n.changed_at > coalesce(n.seen_at, '-infinity'))),
    'target', case when person.id is not null then public.attendance_state(person.id, sid) || jsonb_build_object('name', person.display_name) end,
    'team', (select coalesce(jsonb_agg(jsonb_build_object('name', s.display_name, 'state', public.attendance_state(s.id, sid)->>'state')
        order by s.display_name), '[]')
      from public.staff_directory s where s.active and s.deleted_at is null and s.id <> actor_id
        and s.pin_hash is not null and lower(trim(coalesce(s.email, ''))) <> admin_email and public.staff_has_store_access(s.id, sid)),
    'timesheet', (select coalesce(jsonb_agg(jsonb_build_object('name', s.display_name,
        'start', to_char(r.clock_in at time zone 'Australia/Brisbane', 'HH24:MI'),
        'end', to_char(coalesce(r.clock_out, right_now) at time zone 'Australia/Brisbane', 'HH24:MI'),
        'break_minutes', (public.attendance_record_payload(r.id)->>'break_minutes')::integer,
        'open', r.clock_out is null) order by r.clock_in), '[]')
      from public.attendance_records r join public.staff_directory s on s.id = r.staff_id where r.store_id = sid and r.work_date = today));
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
  if not public.is_valid_admin_session(session_token) then raise exception 'Invalid admin session'; end if;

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
          'store_ids', (select coalesce(jsonb_agg(a.store_id), '[]') from public.staff_store_assignments a where a.staff_id = s.id),
          'has_target', coalesce(c.has_target, true), 'target_minutes', c.target_minutes, 'starts_on', c.starts_on, 'ends_on', c.ends_on,
          'summary', public.attendance_summary(s.id, from_date, true)) order by s.display_name), '[]')
        from public.staff_directory s left join public.attendance_staff_settings c on c.staff_id = s.id
        where lower(trim(coalesce(s.email, ''))) <> 'techm8contact@gmail.com' and ((s.active and s.deleted_at is null)
          or exists (select from public.attendance_records r where r.staff_id = s.id and r.work_date between from_date and from_date + 13))),
      'shifts', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'staff_id', staff_id, 'store_id', store_id, 'work_date', work_date,
          'start', to_char(start_time, 'HH24:MI'), 'end', to_char(end_time, 'HH24:MI'), 'break_minutes', break_minutes, 'note', note, 'published', published)), '[]')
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

  if action_name = 'save_shift' then
    day_value := (payload->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
    perform pg_catalog.pg_advisory_xact_lock(724019, who::integer);
    if not public.staff_has_store_access(who, sid) then raise exception 'This staff member is not assigned to that store.'; end if;
    if (payload->>'end')::time <= (payload->>'start')::time then raise exception 'The end time must be after the start time.'; end if;
    if (payload->>'end')::time - (payload->>'start')::time <= make_interval(mins => (payload->>'break_minutes')::integer) then
      raise exception 'The break is longer than the shift.';
    end if;
    if rid is not null then
      select * into shift from public.attendance_shifts where id = rid for update;
      if not found then raise exception 'This shift was already removed. Reload the page.'; end if;
      perform public.attendance_assert_unlocked(shift.work_date);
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
    from_date := (payload->>'week_start')::date;
    perform public.attendance_assert_unlocked(from_date);
    for shift in select s.* from public.attendance_shifts s join public.staff_directory d on d.id = s.staff_id and d.active and d.deleted_at is null
        where s.store_id = sid and s.work_date between from_date - 7 and from_date - 1 loop
      if not public.staff_has_store_access(shift.staff_id, sid) or exists (select from public.attendance_shifts s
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
    from_date := (payload->>'week_start')::date;
    perform public.attendance_assert_unlocked(from_date);
    update public.attendance_shifts set published = true, updated_at = now()
      where store_id = sid and work_date between from_date and from_date + 6 and not published;
    get diagnostics affected = row_count;
    day_value := from_date; after_row := jsonb_build_object('store_id', sid, 'published', affected);
  elsif action_name = 'save_leave' then
    day_value := (payload->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
    select to_jsonb(l) into before_row from public.attendance_leave l where staff_id = who and work_date = day_value;
    insert into public.attendance_leave as l (staff_id, work_date, leave_type, minutes)
      values (who, day_value, payload->>'leave_type', (payload->>'minutes')::integer)
      on conflict (staff_id, work_date) do update set leave_type = excluded.leave_type, minutes = excluded.minutes
      returning to_jsonb(l) into after_row;
  elsif action_name = 'delete_leave' then
    delete from public.attendance_leave where id = rid returning to_jsonb(attendance_leave) into before_row;
    if before_row is null then raise exception 'This leave was already removed. Reload the page.'; end if;
    who := (before_row->>'staff_id')::bigint; day_value := (before_row->>'work_date')::date;
    perform public.attendance_assert_unlocked(day_value);
  elsif action_name in ('save_record', 'delete_record') then
    if why = '' then raise exception 'Enter a reason for this change.'; end if;
    if rid is not null then
      select * into rec from public.attendance_records where id = rid for update;
      if not found then raise exception 'This record was already removed. Reload the page.'; end if;
      before_row := public.attendance_record_payload(rid);
      who := rec.staff_id; sid := rec.store_id; day_value := rec.work_date;
    else
      day_value := (payload->>'work_date')::date;
    end if;
    perform pg_catalog.pg_advisory_xact_lock(724019, who::integer);
    perform public.attendance_assert_unlocked(day_value);
    if action_name = 'delete_record' then
      delete from public.attendance_records where id = rid;
    else
      if not exists (select from public.attendance_stores e where e.store_id = sid and e.enabled_on <= day_value) then
        raise exception 'That store does not record attendance on this date.';
      end if;
      t_in := (day_value + (payload->>'clock_in')::time) at time zone 'Australia/Brisbane';
      t_out := (day_value + nullif(payload->>'clock_out', '')::time) at time zone 'Australia/Brisbane';
      if t_in is null or t_in > now() or t_out > now() then raise exception 'Times cannot be empty or in the future.'; end if;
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
    insert into public.attendance_periods (start_date) values (from_date) on conflict do nothing;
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

do $$
declare f text;
begin
  foreach f in array array['attendance_note_roster_change()', 'attendance_roster_pending()', 'attendance_my_hours(bigint, integer)', 'my_attendance(text, integer)',
    'attendance_roster_mail(text)', 'attendance_roster_mailed(text, bigint, timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.my_attendance(text, integer) to anon, authenticated, service_role;
grant execute on function public.attendance_roster_mail(text), public.attendance_roster_mailed(text, bigint, timestamptz) to service_role;

-- Rosters published before this existed: staff were never told, so offer the email.
insert into public.attendance_roster_notices (staff_id)
  select distinct staff_id from public.attendance_shifts where published and work_date >= public.attendance_today();

notify pgrst, 'reload schema';
