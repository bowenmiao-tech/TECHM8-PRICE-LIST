-- Each return of a device is a new immutable snapshot, separate from the
-- original intake, signed repair card, invoices and payments.
create table public.pos_repair_device_receivings (
  id uuid primary key,
  repair_ticket_id bigint not null references public.pos_repair_tickets(id),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  photo_ids uuid[] not null default '{}',
  previous_device_in_store boolean not null,
  start_repair boolean not null,
  received_by text not null,
  received_at timestamptz not null default now()
);
create index pos_repair_device_receivings_ticket_date_idx
  on public.pos_repair_device_receivings(repair_ticket_id, received_at desc);
alter table public.pos_repair_device_receivings enable row level security;
revoke all on public.pos_repair_device_receivings from public, anon, authenticated, service_role;
grant select, insert on public.pos_repair_device_receivings to service_role;

create function public.receive_pos_repair_device(session_token text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor jsonb;
  ticket public.pos_repair_tickets%rowtype;
  existing public.pos_repair_device_receivings%rowtype;
  receiving_id uuid := (payload->>'id')::uuid;
  snapshot_value jsonb := payload->'snapshot';
  photos uuid[];
  start_value boolean := coalesce((payload->>'start_repair')::boolean, true);
  item record;
  tests_count integer;
begin
  actor := public.pos_authorized_actor(session_token,payload->>'store_code',null);
  if receiving_id is null then raise exception 'Receiving ID is required'; end if;
  select * into ticket from public.pos_repair_tickets
    where ticket_code=coalesce(btrim(payload->>'ticket_code'),'') for update;
  if not found then raise exception 'Repair ticket not found'; end if;
  if ticket.store_id is distinct from (actor->>'store_id')::bigint then raise exception 'Repair ticket belongs to another store'; end if;
  if jsonb_typeof(snapshot_value) is distinct from 'object' then raise exception 'Receiving snapshot is required'; end if;
  if snapshot_value->>'profile' not in ('mobile','computer') or snapshot_value->>'profile' is null then raise exception 'Choose a test profile'; end if;
  if jsonb_typeof(snapshot_value->'tests') is distinct from 'object' then raise exception 'Function tests are required'; end if;
  select count(*) into tests_count from jsonb_each(snapshot_value->'tests');
  if tests_count < 1 or tests_count > 80 then raise exception 'Complete the function test checklist'; end if;
  for item in select key,value from jsonb_each_text(snapshot_value->'tests') loop
    if length(item.key)>150 or item.value not in ('Pass','Fail','Not tested','N/A') or item.value is null then
      raise exception 'Invalid function test result';
    end if;
  end loop;
  if exists(select 1 from jsonb_each_text(snapshot_value->'tests') where value='Not tested')
    and btrim(coalesce(snapshot_value->>'cannot_test_reason',''))='' then
    raise exception 'Explain why some tests could not be completed';
  end if;
  if btrim(coalesce(snapshot_value->>'condition_notes',''))='' then raise exception 'Record the device condition at handover'; end if;
  if length(snapshot_value::text)>20000 then raise exception 'Receiving notes are too long'; end if;
  if jsonb_typeof(payload->'photo_ids') is distinct from 'array' or jsonb_array_length(payload->'photo_ids')>12 then
    raise exception 'Select up to 12 receiving photos';
  end if;
  select coalesce(array_agg(value::uuid order by ordinality),'{}'::uuid[]) into photos
    from jsonb_array_elements_text(payload->'photo_ids') with ordinality p(value,ordinality);
  if cardinality(photos)=0 and btrim(coalesce(snapshot_value->>'no_photos_reason',''))='' then
    raise exception 'Add receiving photos or record why photos are unavailable';
  end if;
  if cardinality(photos) <> (select count(distinct p) from unnest(photos) p) then raise exception 'Duplicate receiving photos'; end if;

  select * into existing from public.pos_repair_device_receivings where id=receiving_id;
  if found then
    if existing.repair_ticket_id<>ticket.id or existing.snapshot<>snapshot_value
      or existing.photo_ids<>photos or existing.start_repair<>start_value then
      raise exception 'Receiving ID already used with different details';
    end if;
    -- Retries never repeat a transition or change the original receiving staff.
    return jsonb_build_object('ok',true,'id',existing.id,'ticket',public.pos_repair_ticket_payload(ticket));
  end if;
  if not ticket.active or ticket.closed_at is not null then raise exception 'Reopen this repair before receiving its device'; end if;
  if ticket.card_kind='memo' or ticket.special_order then raise exception 'Only a device repair can receive a device'; end if;
  if exists(select 1 from unnest(photos) p where not exists(
    select 1 from public.pos_repair_ticket_updates u
    join storage.objects o on o.bucket_id='repair-ticket-photos' and o.name=u.storage_path
    where u.id=p and u.repair_ticket_id=ticket.id and u.kind='photo'
  )) then raise exception 'A receiving photo is missing or belongs to another ticket'; end if;

  insert into public.pos_repair_device_receivings(id,repair_ticket_id,snapshot,photo_ids,previous_device_in_store,start_repair,received_by)
    values(receiving_id,ticket.id,snapshot_value,photos,ticket.device_in_store,start_value,actor->>'staff_name');
  -- Deliberately update only custody/workflow fields. Never touch intake,
  -- price, invoice lines, deposit, payment status or original signatures.
  update public.pos_repair_tickets set
    device_in_store=true,
    status=case when start_value then 'repairing' else status end,
    status_updated_at=case when start_value and status<>'repairing' then now() else status_updated_at end,
    updated_at=now(),updated_by=actor->>'staff_name',
    activity=jsonb_build_array(jsonb_build_object('id',receiving_id::text,'type','device-received','field','device_in_store',
      'text','received the device and saved a new inspection','staffName',actor->>'staff_name','at',now())) || coalesce(activity,'[]'::jsonb)
  where id=ticket.id returning * into ticket;
  return jsonb_build_object('ok',true,'id',receiving_id,'ticket',public.pos_repair_ticket_payload(ticket));
end;
$$;

create function public.get_pos_repair_device_receivings(session_token text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor jsonb; ticket public.pos_repair_tickets%rowtype; rows jsonb;
begin
  actor:=public.pos_authorized_actor(session_token,payload->>'store_code',null);
  select * into ticket from public.pos_repair_tickets where ticket_code=coalesce(btrim(payload->>'ticket_code'),'');
  if not found then raise exception 'Repair ticket not found'; end if;
  if ticket.store_id is distinct from (actor->>'store_id')::bigint then raise exception 'Repair ticket belongs to another store'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'snapshot',r.snapshot,'received_by',r.received_by,'received_at',r.received_at,
    'previous_device_in_store',r.previous_device_in_store,'start_repair',r.start_repair,
    'photos',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'file_name',u.file_name,'storage_path',u.storage_path) order by p.ordinality)
      from unnest(r.photo_ids) with ordinality p(id,ordinality) join public.pos_repair_ticket_updates u on u.id=p.id and u.repair_ticket_id=ticket.id),'[]'::jsonb)
  ) order by r.received_at desc,r.id),'[]'::jsonb) into rows from public.pos_repair_device_receivings r where r.repair_ticket_id=ticket.id;
  return jsonb_build_object('ok',true,'receivings',rows,'writable',ticket.active and ticket.closed_at is null);
end;
$$;
revoke all on function public.receive_pos_repair_device(text,jsonb) from public,anon,authenticated;
revoke all on function public.get_pos_repair_device_receivings(text,jsonb) from public,anon,authenticated;
grant execute on function public.receive_pos_repair_device(text,jsonb) to service_role;
grant execute on function public.get_pos_repair_device_receivings(text,jsonb) to service_role;
