-- Planning and staff self-service. Keep payroll and existing POS clock actions intact.
create table public.roster_rules (
  singleton boolean primary key default true check(singleton),
  travel integer not null default 30 check(travel between 0 and 240),
  rest integer not null default 10 check(rest between 0 and 24),
  days integer not null default 6 check(days between 1 and 14),
  daily integer not null default 10 check(daily between 1 and 24),
  delay integer not null default 15 check(delay between 0 and 180)
);
insert into public.roster_rules default values;
create table public.roster_unavailable (
  id bigint generated always as identity primary key,
  staff_id bigint not null references public.staff_directory(id),
  work_date date not null, starts time not null, ends time not null,
  check(ends > starts), unique(staff_id, work_date, starts, ends)
);
create table public.roster_closures (
  store_id bigint not null references public.store_locations(id),
  work_date date not null, primary key(store_id,work_date)
);
create table public.roster_responses (
  shift_id bigint primary key references public.attendance_shifts(id) on delete cascade,
  viewed_at timestamptz not null default now(), confirmed_at timestamptz
);
create table public.roster_requests (
  id bigint generated always as identity primary key,
  kind text not null check(kind in ('leave','swap')),
  staff_id bigint not null references public.staff_directory(id),
  colleague bigint references public.staff_directory(id),
  work_date date not null, leave_type text check(leave_type in ('annual','personal','unpaid')),
  minutes integer check(minutes between 1 and 1440),
  shift_id bigint, shift_version timestamptz, return_id bigint, return_version timestamptz,
  details text not null, status text not null check(status in ('invited','countered','pending','approved','declined','withdrawn','expired')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(staff_id <> colleague)
);
create unique index roster_leave_active on public.roster_requests(staff_id,work_date) where kind='leave' and status='pending';
create unique index roster_swap_active on public.roster_requests(shift_id) where status in ('pending','countered','invited');
create index roster_requests_peer on public.roster_requests(colleague, status);
create index roster_requests_owner on public.roster_requests(staff_id,status);
do $$
declare t text;
begin
 foreach t in array array['roster_rules','roster_unavailable','roster_closures','roster_responses','roster_requests'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
 end loop;
end $$;

create function public.roster_reset_response() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op = 'UPDATE' and (new.staff_id,new.store_id,new.work_date,new.start_time,new.end_time,new.break_minutes,new.note,new.published)
     is not distinct from (old.staff_id,old.store_id,old.work_date,old.start_time,old.end_time,old.break_minutes,old.note,old.published)
 then new.updated_at:=old.updated_at; return new; end if;
 delete from public.roster_responses where shift_id=old.id;
 update public.roster_requests set status='expired',updated_at=clock_timestamp()
   where (shift_id=old.id or return_id=old.id) and status in ('pending','countered','invited');
 if tg_op='DELETE' then return old; end if;
 new.updated_at:=clock_timestamp();
 return new;
end $$;
create trigger roster_reset before update or delete on public.attendance_shifts for each row execute function public.roster_reset_response();

create function public.roster_issue(who bigint, shop bigint, d date, t1 time, t2 time, ignore_id bigint default null)
returns text language plpgsql stable set search_path='' as $$
declare gap interval;
begin
 if exists(select from public.roster_closures where store_id=shop and work_date=d) then return 'Store is marked closed for this date.'; end if;
 if exists(select from public.roster_unavailable where staff_id=who and work_date=d and starts<t2 and ends>t1)
   then return 'Staff member is unavailable during this shift.'; end if;
 if exists(select from public.attendance_shifts where staff_id=who and work_date=d and id is distinct from ignore_id
     and (store_id=shop or (start_time<t2 and end_time>t1))) then return 'Staff member already has an overlapping shift.'; end if;
 select make_interval(mins=>travel) into gap from public.roster_rules;
 if exists(select from public.attendance_shifts where staff_id=who and store_id<>shop and id is distinct from ignore_id
   and work_date between d-1 and d+1 and work_date+start_time < d+t2+gap and work_date+end_time > d+t1-gap)
   then return 'Travel time between stores is too short.'; end if;
 return null;
end $$;

-- All information returned to colleagues is limited to the shift offered and eligible names.
create function public.roster_label(s public.attendance_shifts) returns text language sql stable set search_path='' as $$
 select l.store_name||' · '||to_char(s.work_date,'Dy DD Mon YYYY')||' · '||to_char(s.start_time,'HH24:MI')||'–'||to_char(s.end_time,'HH24:MI')||' · '||s.break_minutes||'m break'
 from public.store_locations l where l.id=s.store_id
$$;

create function public.roster_request_list(who bigint) returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'work_date',r.work_date,
   'owner',d.display_name,'peer',c.display_name,'mine',r.staff_id=who,'status',
    case when r.status in ('pending','countered','invited') and r.work_date<public.attendance_today() then 'expired' else r.status end,
   'details',r.details,'minutes',r.minutes,'version',r.updated_at,'staff_id',r.staff_id,
   'shift_id',r.shift_id,'return_id',r.return_id,
   'affected',case when who is null and r.kind='leave' and r.status='pending' then
    (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'version',x.updated_at,'label',public.roster_label(x),'published',x.published)),'[]')
      from public.attendance_shifts x where x.staff_id=r.staff_id and x.work_date=r.work_date) end) order by r.created_at desc),'[]')
 from public.roster_requests r join public.staff_directory d on d.id=r.staff_id
 left join public.staff_directory c on c.id=r.colleague
 where (who is null or r.staff_id=who or r.colleague=who)
   and (r.work_date>=public.attendance_today()-28 or r.updated_at>=now()-interval '14 days')
$$;

create function public.roster_staff(session_token text, payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 ident jsonb:=public.verify_staff_session(session_token); who bigint:=(ident->>'staff_id')::bigint;
 today date:=public.attendance_today(); d date; last_day date; t1 time; t2 time;
 task text:=payload->>'action'; rid bigint:=(payload->>'id')::bigint; peer bigint:=(payload->>'colleague')::bigint;
 req public.roster_requests%rowtype; s public.attendance_shifts%rowtype; other public.attendance_shifts%rowtype;
 result jsonb; new_id bigint; day_idx date;
begin
 if (ident->>'ok')::boolean is not true or not exists(select from public.staff_directory where id=who and active and deleted_at is null)
  then raise exception 'Sign in again.'; end if;
 perform pg_advisory_xact_lock(724018,1);
 if task='load' then
   result:=public.attendance_my_hours(who,(payload->>'offset')::integer);
   d:=(result->>'start')::date;
   insert into public.roster_responses(shift_id)
     select id from public.attendance_shifts where staff_id=who and published and work_date between greatest(d,today) and d+13
     on conflict do nothing;
   return result || jsonb_build_object('name',ident->>'staff_name',
    'requests',public.roster_request_list(who),
    'blocks',(select coalesce(jsonb_agg(to_jsonb(u) order by work_date,starts),'[]') from public.roster_unavailable u where staff_id=who and work_date>=today),
    'shifts',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'work_date',x.work_date,'store',l.store_name,
      'start',to_char(x.start_time,'HH24:MI'),'end',to_char(x.end_time,'HH24:MI'),'break_minutes',x.break_minutes,
      'note',x.note,'version',x.updated_at,'confirmed',a.confirmed_at is not null,
      'peers',case when x.work_date>=today then (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.display_name) order by p.display_name),'[]')
        from public.staff_directory p where p.id<>who and public.attendance_can_schedule(p.id,x.store_id,x.work_date)) else '[]'::jsonb end)
      order by x.work_date,x.start_time),'[]') from public.attendance_shifts x join public.store_locations l on l.id=x.store_id
      left join public.roster_responses a on a.shift_id=x.id where x.staff_id=who and x.published and x.work_date between d and d+13));
 end if;
 if task in ('block','leave') then
   d:=(payload->>'day')::date;
   last_day:=coalesce((payload->>'last_day')::date,d);
   if d is null or d<today or last_day<d or last_day>d+30 or last_day>today+366 then raise exception 'Choose 1–31 days within the next year.'; end if;
   t1:=coalesce((payload->>'start')::time,'00:00'::time);
   t2:=coalesce((payload->>'end')::time,'24:00'::time);
   if t2<=t1 then raise exception 'End must follow start.'; end if;
   for i in 0..(last_day-d) loop
     day_idx:=d+i;
     if task='block' then
       if exists(select from public.attendance_shifts where staff_id=who and published and work_date=day_idx and start_time<t2 and end_time>t1)
         then raise exception 'Published shift on %. Request leave or cover instead.',day_idx; end if;
       if exists(select from public.roster_unavailable where staff_id=who and work_date=day_idx and starts<t2 and ends>t1)
         then raise exception 'Availability already blocked on %.',day_idx; end if;
       insert into public.roster_unavailable(staff_id,work_date,starts,ends) values(who,day_idx,t1,t2);
     else
       if (payload->>'leave_type') is null or (payload->>'minutes') is null or exists(select from public.attendance_leave where staff_id=who and work_date=day_idx)
         or exists(select from public.roster_requests where staff_id=who and kind='leave' and work_date=day_idx and status='pending')
         then raise exception 'Check leave hours and existing requests on %.',day_idx; end if;
       insert into public.roster_requests(kind,staff_id,work_date,leave_type,minutes,details,status)
       values('leave',who,day_idx,payload->>'leave_type',(payload->>'minutes')::integer,
       initcap(payload->>'leave_type')||' leave · '||day_idx::text,'pending') returning id into new_id;
     end if;
   end loop;
 elsif task='unblock' then
   delete from public.roster_unavailable where id=rid and staff_id=who and work_date>=today returning work_date into d;
   if not found then raise exception 'Availability changed. Refresh first.'; end if;
 elsif task in ('confirm','offer') then
   select * into s from public.attendance_shifts where id=rid and staff_id=who and work_date>=today and published for update;
   if not found or s.updated_at is distinct from (payload->>'version')::timestamptz then raise exception 'Shift changed. Refresh first.'; end if;
   d:=s.work_date;
   if task='confirm' then
     insert into public.roster_responses(shift_id,confirmed_at) values(rid,now())
     on conflict(shift_id) do update set confirmed_at=coalesce(public.roster_responses.confirmed_at,now());
   else
     if peer=who or not public.attendance_can_schedule(peer,s.store_id,d) or d+s.start_time<=now() at time zone 'Australia/Brisbane'
       then raise exception 'Choose an eligible colleague for a future shift.'; end if;
     if exists(select from public.roster_requests where shift_id=rid and status in ('pending','countered','invited'))
       then raise exception 'A request already exists for this shift.'; end if;
     insert into public.roster_requests(kind,staff_id,colleague,work_date,shift_id,shift_version,details,status)
       values('swap',who,peer,d,rid,s.updated_at,public.roster_label(s),'invited') returning id into new_id;
   end if;
 elsif task in ('accept','decline','withdraw','agree') then
   select * into req from public.roster_requests where id=rid and work_date>=today for update;
   if not found or not ((task='withdraw' and req.staff_id=who and req.status in ('pending','countered','invited'))
     or (task='agree' and req.staff_id=who and req.status='countered' and req.updated_at is not distinct from (payload->>'version')::timestamptz)
     or (task in ('accept','decline') and req.colleague is not distinct from who and req.status='invited'))
     then raise exception 'Request no longer available.'; end if;
   d:=req.work_date;
   if task='agree' then
     update public.roster_requests set status='pending',updated_at=clock_timestamp() where id=rid;
   else
   if task='accept' then
     select * into s from public.attendance_shifts where id=req.shift_id and published and staff_id=req.staff_id and updated_at=req.shift_version;
     if not found or d+s.start_time<=now() at time zone 'Australia/Brisbane' then raise exception 'Shift no longer available.'; end if;
     if payload->>'return_id' is not null then
       select * into other from public.attendance_shifts where id=(payload->>'return_id')::bigint and staff_id=who and published
         and updated_at=(payload->>'return_version')::timestamptz and work_date+start_time>now() at time zone 'Australia/Brisbane';
       if not found or not public.attendance_can_schedule(req.staff_id,other.store_id,other.work_date)
         or public.roster_issue(req.staff_id,other.store_id,other.work_date,other.start_time,other.end_time,s.id) is not null
         or exists(select from public.attendance_leave where staff_id=req.staff_id and work_date=other.work_date) then raise exception 'Cannot exchange these shifts.'; end if;
     end if;
     if public.roster_issue(who,s.store_id,d,s.start_time,s.end_time,other.id) is not null or
       exists(select from public.attendance_leave where staff_id=who and work_date=d) then raise exception 'Check availability, leave and travel time.'; end if;
   end if;
   update public.roster_requests set status=case task when 'accept' then case when other.id is null then 'pending' else 'countered' end when 'withdraw' then 'withdrawn' else 'declined' end,
     return_id=other.id,return_version=other.updated_at,updated_at=clock_timestamp(),
     details=details||case when other.id is null then '' else ' ⇄ '||public.roster_label(other) end where id=rid;
   end if;
 else raise exception 'Unknown request.'; end if;
 insert into public.attendance_audit(actor,action,staff_id,work_date,after_data)
 values(ident->>'staff_name','roster_'||task,who,d,jsonb_build_object('id',coalesce(new_id,rid),'until',last_day));
 return jsonb_build_object('ok',true,'id',new_id);
end $$;
revoke all on function public.roster_staff(text,jsonb) from public,anon,authenticated;
grant execute on function public.roster_staff(text,jsonb) to anon,authenticated,service_role;

create function public.roster_alerts() returns jsonb language sql stable set search_path='' as $$
 with localtime_now as (select now() at time zone 'Australia/Brisbane' as at_time)
 select coalesce(jsonb_agg(jsonb_build_object('name',p.display_name,'store',l.store_name,'start',to_char(s.start_time,'HH24:MI'),
   'minutes',floor(extract(epoch from (t.at_time-(s.work_date+s.start_time)))/60)) order by s.start_time),'[]')
 from public.attendance_shifts s join public.attendance_stores e on e.store_id=s.store_id and e.enabled_on<=s.work_date
 join public.staff_directory p on p.id=s.staff_id join public.store_locations l on l.id=s.store_id
 cross join localtime_now t cross join public.roster_rules g
 where s.work_date=t.at_time::date and s.published and s.work_date+s.start_time+make_interval(mins=>g.delay)<=t.at_time
 and not exists(select from public.attendance_records r where r.staff_id=s.staff_id and r.store_id=s.store_id and r.work_date=s.work_date)
 and not exists(select from public.attendance_leave a where a.staff_id=s.staff_id and a.work_date=s.work_date)
$$;

-- Reassignment is delete + insert in the same transaction. This notifies both people
-- and prevents confirmations or clock data from following a moved shift.
create function public.roster_place(s public.attendance_shifts, who bigint, shop bigint, d date)
returns bigint language plpgsql set search_path='' as $$
declare problem text; new_id bigint;
begin
 perform public.attendance_assert_unlocked(d);
 if d+s.start_time<=now() at time zone 'Australia/Brisbane' or not public.attendance_can_schedule(who,shop,d)
   or exists(select from public.attendance_leave where staff_id=who and work_date=d)
   or exists(select from public.attendance_records where staff_id=who and store_id=shop and work_date=d)
   then raise exception 'Check shift date, assignments, leave and recorded hours.'; end if;
 problem:=public.roster_issue(who,shop,d,s.start_time,s.end_time);
 if problem is not null then raise exception '%',problem; end if;
 insert into public.attendance_shifts(staff_id,store_id,work_date,start_time,end_time,break_minutes,note,published)
   values(who,shop,d,s.start_time,s.end_time,s.break_minutes,case when s.staff_id=who then s.note else '' end,s.published)
   returning id into new_id;
 return new_id;
end $$;

alter function public.admin_attendance(text,jsonb) rename to attendance_admin_core;
revoke all on function public.attendance_admin_core(text,jsonb) from public,anon,authenticated,service_role;

create function public.admin_attendance(session_token text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 task text:=payload->>'action'; rid bigint:=(payload->>'id')::bigint; who bigint:=(payload->>'staff_id')::bigint;
 shop bigint:=(payload->>'store_id')::bigint; d date:=(payload->>'work_date')::date; today date:=public.attendance_today();
 period_day date; week_day date:=(payload->>'week_start')::date;
 s public.attendance_shifts%rowtype; other public.attendance_shifts%rowtype; req public.roster_requests%rowtype;
 result jsonb; problem text; item jsonb; affected integer:=0; skipped integer:=0; old_data jsonb; change_data jsonb;
begin
 if public.is_valid_admin_session(session_token) is not true then raise exception 'Invalid admin session'; end if;
 if task='alerts' then return jsonb_build_object('alerts',public.roster_alerts(),
  'pending',(select count(*) from public.roster_requests where status='pending' and work_date>=today)); end if;
 perform pg_advisory_xact_lock(724018,1);
 if task='load' then
  result:=public.attendance_admin_core(session_token,payload);
  period_day:=(result->>'start')::date;
  return result || jsonb_build_object('rules',(select to_jsonb(g) from public.roster_rules g),
    'local_clock',to_char(now() at time zone 'Australia/Brisbane','HH24:MI'),
    'alerts',public.roster_alerts(),'requests',public.roster_request_list(null),
    'blocks',(select coalesce(jsonb_agg(to_jsonb(u) order by starts),'[]') from public.roster_unavailable u where u.work_date between period_day and period_day+13),
    'closures',(select coalesce(jsonb_agg(to_jsonb(c)),'[]') from public.roster_closures c where c.work_date between period_day and period_day+13),
    'nearby',(select coalesce(jsonb_agg(jsonb_build_object('work_date',work_date,'staff_id',staff_id,'store_id',store_id,
      'start',to_char(start_time,'HH24:MI'),'end',to_char(end_time,'HH24:MI'))),'[]') from public.attendance_shifts
      where work_date between period_day-14 and period_day+27 and work_date not between period_day and period_day+13),
    'responses',(select coalesce(jsonb_object_agg(a.shift_id,case when a.confirmed_at is null then 'Viewed' else 'Confirmed' end),'{}')
      from public.roster_responses a join public.attendance_shifts x on x.id=a.shift_id where x.work_date between period_day and period_day+13));
 elsif task='rules' then
  select to_jsonb(g) into old_data from public.roster_rules g;
  update public.roster_rules set travel=(payload->>'travel')::int,rest=(payload->>'rest')::int,
     days=(payload->>'days')::int,daily=(payload->>'daily')::int,delay=(payload->>'delay')::int where singleton;
 elsif task='closure' then
  perform public.attendance_assert_unlocked(d);
  if d<today or not exists(select from public.store_locations where id=shop and active and not is_test and store_code<>'warehouse')
    then raise exception 'Choose an active store and current or future day.'; end if;
  if (payload->>'closed')::boolean then
    if exists(select from public.attendance_shifts where store_id=shop and work_date=d) then raise exception 'Move or remove shifts before closing this day.'; end if;
    insert into public.roster_closures values(shop,d) on conflict do nothing;
  else delete from public.roster_closures where store_id=shop and work_date=d; end if;
 elsif task in ('copy_week','plan') then
  if extract(isodow from week_day) is distinct from 1 then raise exception 'Select a week starting on Monday.'; end if;
  perform public.attendance_assert_unlocked(week_day);
  perform public.attendance_assert_unlocked(week_day+6);
  d:=week_day;
  if task='copy_week' then
   for s in select * from public.attendance_shifts where store_id=shop and work_date between week_day-7 and week_day-1 order by work_date,staff_id loop
    if not public.attendance_can_schedule(s.staff_id,shop,s.work_date+7)
     or exists(select from public.attendance_leave where staff_id=s.staff_id and work_date=s.work_date+7)
     or exists(select from public.roster_requests where staff_id=s.staff_id and work_date=s.work_date+7 and kind='leave' and status='pending')
     or not exists(select from public.attendance_store_hours where store_id=shop and weekday=extract(isodow from s.work_date))
     or public.roster_issue(s.staff_id,shop,s.work_date+7,s.start_time,s.end_time) is not null then skipped:=skipped+1;
    else
     insert into public.attendance_shifts(staff_id,store_id,work_date,start_time,end_time,break_minutes,note)
     values(s.staff_id,shop,s.work_date+7,s.start_time,s.end_time,s.break_minutes,s.note);
     affected:=affected+1;
    end if;
   end loop;
  else
   if not coalesce(jsonb_array_length(payload->'items') between 1 and 100,false) then raise exception 'Choose draft shifts.'; end if;
   for item in select value from jsonb_array_elements(payload->'items') loop
    if (item->>'work_date')::date not between week_day and week_day+6 or (item->>'work_date')::date+(item->>'start')::time <= now() at time zone 'Australia/Brisbane'
       or exists(select from public.roster_requests where staff_id=(item->>'staff_id')::bigint and work_date=(item->>'work_date')::date and kind='leave' and status='pending')
       or not exists(select from public.attendance_store_hours h where h.store_id=(item->>'store_id')::bigint
          and h.weekday=extract(isodow from (item->>'work_date')::date) and h.open_time<=(item->>'start')::time and h.close_time>=(item->>'end')::time)
       or exists(select from public.attendance_shifts x where x.store_id=(item->>'store_id')::bigint and x.work_date=(item->>'work_date')::date
         and x.start_time<(item->>'end')::time and x.end_time>(item->>'start')::time)
       then raise exception 'Coverage or availability changed. Refresh and regenerate.'; end if;
    perform public.admin_attendance(session_token,jsonb_build_object('action','save_shift','staff_id',item->'staff_id','store_id',item->'store_id',
      'work_date',item->'work_date','start',item->'start','end',item->'end','break_minutes',item->'break_minutes'));
    affected:=affected+1;
   end loop;
  end if;
 elsif task='move' then
  select * into s from public.attendance_shifts where id=rid for update;
  if not found or s.updated_at is distinct from (payload->>'version')::timestamptz or s.work_date+s.start_time<=now() at time zone 'Australia/Brisbane'
     then raise exception 'Shift changed or started. Refresh first.'; end if;
  perform public.attendance_assert_unlocked(s.work_date);
  perform pg_advisory_xact_lock(724019,least(who,s.staff_id)::int);
  perform pg_advisory_xact_lock(724019,greatest(who,s.staff_id)::int);
  if exists(select from public.attendance_records where staff_id=s.staff_id and store_id=s.store_id and work_date=s.work_date)
    then raise exception 'Work has already been recorded.'; end if;
  old_data:=to_jsonb(s);
  delete from public.attendance_shifts where id=s.id;
  rid:=public.roster_place(s,who,shop,d);
 elsif task in ('approve_request','deny_request') then
  select * into req from public.roster_requests where id=rid and status='pending' and work_date>=today for update;
  if not found or req.updated_at is distinct from (payload->>'version')::timestamptz then raise exception 'Request changed. Refresh first.'; end if;
  who:=req.staff_id; d:=req.work_date; old_data:=to_jsonb(req);
  perform public.attendance_assert_unlocked(d);
  update public.roster_requests set status=case when task='deny_request' then 'declined' else 'approved' end,updated_at=clock_timestamp() where id=rid;
  if task='approve_request' then
   perform pg_advisory_xact_lock(724019,least(who,req.colleague)::int);
   perform pg_advisory_xact_lock(724019,greatest(who,req.colleague)::int);
   if req.kind='leave' then
    if exists(select from public.attendance_records where staff_id=who and work_date=d) then raise exception 'Work already recorded. Review the timesheet first.'; end if;
    if exists(select from public.attendance_shifts where staff_id=who and work_date=d) then
      if (payload->'replace_shifts') is distinct from (select jsonb_object_agg(id,updated_at) from public.attendance_shifts where staff_id=who and work_date=d)
      then raise exception 'Review all shifts for this day before approving full-day leave.'; end if;
      for s in select * from public.attendance_shifts where staff_id=who and work_date=d loop
       perform public.attendance_admin_core(session_token,jsonb_build_object('action','delete_shift','id',s.id));
      end loop;
    end if;
    perform public.attendance_admin_core(session_token,jsonb_build_object('action','save_leave','staff_id',who,'work_date',d,
      'leave_type',req.leave_type,'minutes',req.minutes,'expected_at',null));
   else
    select * into s from public.attendance_shifts where id=req.shift_id and published and staff_id=who and updated_at=req.shift_version;
    if not found or d+s.start_time<=now() at time zone 'Australia/Brisbane' then raise exception 'Offered shift changed or started.'; end if;
    if req.return_id is not null then
      select * into other from public.attendance_shifts where id=req.return_id and published and staff_id=req.colleague and updated_at=req.return_version;
      if not found or other.work_date+other.start_time<=now() at time zone 'Australia/Brisbane' then raise exception 'Return shift changed or started.'; end if;
      perform public.attendance_assert_unlocked(other.work_date);
    end if;
    if exists(select from public.attendance_records where (staff_id,store_id,work_date) in
        ((s.staff_id,s.store_id,s.work_date),(other.staff_id,other.store_id,other.work_date))) then raise exception 'Work already recorded.'; end if;
    delete from public.attendance_shifts where id in (s.id,other.id);
    perform public.roster_place(s,req.colleague,s.store_id,s.work_date);
    if other.id is not null then perform public.roster_place(other,who,other.store_id,other.work_date); end if;
    old_data:=old_data||jsonb_build_object('offered',to_jsonb(s),'returned',to_jsonb(other));
   end if;
  end if;
 else
  if task='save_shift' then
    problem:=public.roster_issue(who,shop,d,(payload->>'start')::time,(payload->>'end')::time,rid);
    if problem is not null and not (problem like 'Travel time%' and coalesce((payload->>'approve_travel')::boolean,false)) then raise exception '%',problem; end if;
  elsif task='publish' then
    for s in select * from public.attendance_shifts where store_id=shop and not published and work_date between week_day and week_day+6 loop
     problem:=public.roster_issue(s.staff_id,shop,s.work_date,s.start_time,s.end_time,s.id);
     if problem is not null and not (problem like 'Travel time%' and coalesce((payload->>'approve_travel')::boolean,false)) then raise exception '%',problem; end if;
    end loop;
  end if;
  result:=public.attendance_admin_core(session_token,payload);
  if task in ('publish','save_shift') and (payload->>'approve_travel')::boolean then
    insert into public.attendance_audit(actor,action,staff_id,work_date,after_data)
      values('Admin','approve_travel',who,coalesce(d,week_day),jsonb_build_object('store_id',shop,'shift_id',rid));
  end if;
  return result;
 end if;
 change_data:=payload-'items';
 insert into public.attendance_audit(actor,action,staff_id,work_date,before_data,after_data)
 values('Admin',task,who,d,old_data,change_data);
 return jsonb_build_object('ok',true,'affected',affected,'skipped',skipped,'id',rid);
end $$;
revoke all on function public.admin_attendance(text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_attendance(text,jsonb) to anon,authenticated,service_role;
do $$
declare f text;
begin
 foreach f in array array['roster_alerts()','roster_place(public.attendance_shifts,bigint,bigint,date)',
 'roster_label(public.attendance_shifts)','roster_issue(bigint,bigint,date,time,time,bigint)',
 'roster_reset_response()','roster_request_list(bigint)'] loop
  execute format('revoke all on function public.%s from public,anon,authenticated',f);
 end loop;
end $$;
notify pgrst,'reload schema';
