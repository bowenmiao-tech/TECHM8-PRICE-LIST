-- Minimal stand-ins for the live tables and session helpers the attendance migration uses.
create role anon; create role authenticated; create role service_role;
create table public.store_locations(id bigint primary key, store_code text unique, store_name text, sort_order int default 0, active boolean default true, is_test boolean default false);
create table public.staff_directory(id bigint primary key, display_name text, email text, active boolean default true, deleted_at timestamptz, pin_hash text, job_role text default 'staff');
create table public.staff_store_assignments(staff_id bigint, store_id bigint, is_primary boolean default false, primary key(staff_id,store_id));
insert into public.store_locations(id,store_code,store_name,sort_order) values (3,'warehouse','Warehouse',0),(2,'parkridge','Park Ridge',2),(103,'booval','Booval',7);
insert into public.staff_directory(id,display_name,email,pin_hash) values
 (1,'Boss','techm8contact@gmail.com','9999'),(11,'Alex Test','alex@example.invalid','1111'),(12,'Blair Test','blair@example.invalid','2222'),(13,'Casey Test','casey@example.invalid','3333');
insert into public.staff_store_assignments values (11,103,true),(12,103,true),(12,2,false),(13,2,true);
create function public.staff_has_store_access(a bigint,b bigint) returns boolean language sql stable set search_path='' as $$ select exists(select from public.staff_store_assignments where staff_id=a and store_id=b) $$;
-- Test session tokens are "staff-<id>"; the admin session is "admin".
create function public.is_valid_admin_session(session_token text) returns boolean language sql stable as $$ select session_token='admin' $$;
create function public.verify_staff_pin(session_token text,target_staff_name text,input_pin text) returns jsonb language sql stable set search_path='' as $$
 select coalesce((select jsonb_build_object('ok',true,'staff_id',id,'staff_name',display_name) from public.staff_directory where lower(display_name)=lower(target_staff_name) and pin_hash=input_pin),'{"ok":false,"message":"Incorrect staff PIN"}') $$;
create function public.pos_authorized_actor(session_token text,target_store_code text,requested_staff_name text default null) returns jsonb language plpgsql stable set search_path='' as $$
declare s public.staff_directory; l public.store_locations; signed bigint:=nullif(replace(session_token,'staff-',''),'')::bigint;
begin
 select * into l from public.store_locations where store_code=target_store_code; if not found then raise exception 'Store not found'; end if;
 if signed=1 and requested_staff_name is not null then select * into s from public.staff_directory where lower(display_name)=lower(requested_staff_name); else select * into s from public.staff_directory where id=signed; end if;
 if s.id is null or not (signed=1 or public.staff_has_store_access(s.id,l.id)) then raise exception 'Store access denied'; end if;
 return jsonb_build_object('ok',true,'staff_id',s.id,'staff_name',s.display_name,'staff_email',s.email,'store_id',l.id,'store_code',l.store_code,'store_name',l.store_name);
end $$;
create function public.verify_staff_session(session_token text) returns jsonb language sql stable set search_path='' as $$
 select coalesce((select jsonb_build_object('ok',true,'staff_id',id,'staff_name',display_name,'staff_email',email) from public.staff_directory where 'staff-'||id=session_token),'{"ok":false}') $$;
