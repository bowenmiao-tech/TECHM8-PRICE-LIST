-- Runs against the live helpers (sessions, PIN hashing, store access). Everything rolls back.
begin;
do $test$
declare
  token text := gen_random_uuid()::text; device text := repeat('d', 32); person bigint; r jsonb;
  who text := 'check-' || substr(md5(random()::text), 1, 8); sid bigint;
begin
  select id into strict sid from public.store_locations where store_code = 'booval';
  insert into public.staff_directory(display_name, default_store_id, credentials_initialized_at, email, pin_hash)
    values (who, sid, now(), who || '@example.invalid', extensions.crypt('4821', extensions.gen_salt('bf'))) returning id into person;
  insert into public.staff_store_assignments(store_id, staff_id, is_primary) values (sid, person, true) on conflict do nothing;
  insert into public.staff_sessions(staff_id, session_hash, token_digest, expires_at)
    values (person, extensions.crypt(token, extensions.gen_salt('bf')), encode(extensions.digest(token, 'sha256'), 'hex'), now() + interval '1 minute');
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'status'));
  if not (r->>'enabled')::boolean or r->'me'->>'state' <> 'none' then raise exception 'status %', r; end if;
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'arrive', 'pin', '0000', 'device_token', device));
  if (r->>'ok')::boolean then raise exception 'wrong PIN accepted'; end if;
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'arrive', 'pin', '4821', 'device_token', device));
  if r->>'event' <> 'clock_in' then raise exception 'arrive %', r; end if;
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'break_start', 'device_token', device));
  if r->'me'->>'state' <> 'break' then raise exception 'break %', r; end if;
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'arrive', 'pin', '4821', 'device_token', device));
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'clock_out', 'device_token', device));
  if r->'me'->>'state' <> 'ended' then raise exception 'finish %', r; end if;
  r := public.pos_attendance(token, jsonb_build_object('store_code', 'booval', 'staff_name', who, 'action', 'my_hours'));
  if jsonb_array_length(r->'records') <> 1 or (r->'summary'->>'target')::integer <> 4560 then raise exception 'hours %', r; end if;
  begin
    perform public.pos_attendance(token, jsonb_build_object('store_code', 'toowong', 'staff_name', who, 'action', 'status'));
    raise exception 'wrong store accepted' using errcode = 'Z9999';
  exception when others then if sqlstate = 'Z9999' then raise; end if; end;
  begin
    perform public.admin_attendance(token, '{"action":"load"}');
    raise exception 'staff reached admin' using errcode = 'Z9999';
  exception when others then if sqlstate = 'Z9999' then raise; end if; end;
  insert into public.admin_sessions(admin_user_id, session_hash, expires_at)
    select id, extensions.crypt(token, extensions.gen_salt('bf')), now() + interval '1 minute' from public.admin_users order by id limit 1;
  r := public.admin_attendance(token, '{"action":"load"}');
  if jsonb_array_length(r->'records') < 1 or r->'stores'->0->>'code' <> 'booval' then raise exception 'admin load'; end if;
  if has_table_privilege('anon', 'public.attendance_records', 'select')
    or has_function_privilege('anon', 'public.attendance_finish(bigint,timestamptz,bigint)', 'execute')
    or not has_function_privilege('anon', 'public.pos_attendance(text,jsonb)', 'execute') then raise exception 'privileges'; end if;
end $test$;
select 'staff attendance live checks passed' as result;
rollback;
