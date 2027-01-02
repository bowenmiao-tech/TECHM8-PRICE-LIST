-- Every device handover needs a front and a back photo. Yes / No matches the
-- intake function test's answer for accessories. Signature and grants are unchanged.
create or replace function public.receive_pos_repair_device(session_token text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor jsonb;
  ticket public.pos_repair_tickets%rowtype;
  existing public.pos_repair_device_receivings%rowtype;
  receiving_id uuid := (payload->>'id')::uuid;
  snapshot_value jsonb := payload->'snapshot';
  photos uuid[];
  front_photo uuid;
  back_photo uuid;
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
    if length(item.key)>150 or item.value not in ('Pass','Fail','Yes','No','Not tested','N/A') or item.value is null then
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
  front_photo := nullif(snapshot_value->>'front_photo_id','')::uuid;
  back_photo := nullif(snapshot_value->>'back_photo_id','')::uuid;
  if front_photo is null or back_photo is null or front_photo = back_photo
    or not (front_photo = any(photos)) or not (back_photo = any(photos)) then
    raise exception 'Take a front photo and a back photo of the device. Refresh the page if you cannot see these buttons';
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
