-- Rollback-only integration test, run after the receiving migration.
begin;
create temp table receiving_test_result(check_name text,passed boolean) on commit drop;
do $$
declare
  token text:=extensions.gen_random_uuid()::text;
  staff_id_value bigint;
  code text;
  store_code_value text;
  other_code text;
  ticket_before public.pos_repair_tickets%rowtype;
  ticket_after public.pos_repair_tickets%rowtype;
  other_ticket public.pos_repair_tickets%rowtype;
  record_id uuid:=extensions.gen_random_uuid();
  second_id uuid:=extensions.gen_random_uuid();
  photo_id uuid:=extensions.gen_random_uuid();
  back_id uuid:=extensions.gen_random_uuid();
  other_photo_id uuid:=extensions.gen_random_uuid();
  result jsonb;
  baseline jsonb;
  body jsonb;
  rows jsonb;
  denied boolean;
  bad record;
  count_before bigint;
begin
  select id into staff_id_value from public.staff_directory where active and lower(trim(email))='techm8contact@gmail.com' limit 1;
  assert staff_id_value is not null;
  insert into public.staff_sessions(staff_id,session_hash,token_digest,expires_at)
    values(staff_id_value,extensions.crypt(token,extensions.gen_salt('bf')),encode(extensions.digest(token,'sha256'),'hex'),now()+interval '5 minutes');
  select t.* into ticket_before from public.pos_repair_tickets t
    where t.active and t.closed_at is null and t.card_kind='repair' and not t.special_order
      and t.intake#>>'{legacy,sourceSystem}' is distinct from 'repairdesk'
      and exists(select 1 from public.pos_sales_order_lines l join public.pos_sales_orders o on o.id=l.sales_order_id
        where l.repair_ticket_id=t.id and o.amount_paid>0 and o.amount_paid<o.total)
    limit 1;
  assert ticket_before.id is not null,'No open repair with a paid deposit available for rollback test';
  code:=ticket_before.ticket_code;
  select store_code into store_code_value from public.store_locations where id=ticket_before.store_id;
  select ticket_code into other_code from public.pos_repair_tickets where active and store_id<>ticket_before.store_id limit 1;
  select * into other_ticket from public.pos_repair_tickets where ticket_code=other_code;
  if other_ticket.id is not null then
    insert into storage.objects(bucket_id,name) values('repair-ticket-photos',other_ticket.store_id||'/'||other_ticket.id||'/'||other_photo_id||'.jpg');
    insert into public.pos_repair_ticket_updates(id,repair_ticket_id,kind,storage_path,file_name,author)
      values(other_photo_id,other_ticket.id,'photo',other_ticket.store_id||'/'||other_ticket.id||'/'||other_photo_id||'.jpg','other-ticket.jpg','Test');
  end if;
  baseline:=public.pos_repair_ticket_payload(ticket_before);
  select count(*) into count_before from public.pos_repair_ticket_updates where repair_ticket_id=ticket_before.id;
  -- Use a storage metadata fixture; no actual object is uploaded or changed.
  insert into storage.objects(bucket_id,name) values('repair-ticket-photos',ticket_before.store_id||'/'||ticket_before.id||'/'||photo_id||'.jpg');
  insert into public.pos_repair_ticket_updates(id,repair_ticket_id,kind,storage_path,file_name,author)
    values(photo_id,ticket_before.id,'photo',ticket_before.store_id||'/'||ticket_before.id||'/'||photo_id||'.jpg','handover.jpg','Test');
  insert into storage.objects(bucket_id,name) values('repair-ticket-photos',ticket_before.store_id||'/'||ticket_before.id||'/'||back_id||'.jpg');
  insert into public.pos_repair_ticket_updates(id,repair_ticket_id,kind,storage_path,file_name,author)
    values(back_id,ticket_before.id,'photo',ticket_before.store_id||'/'||ticket_before.id||'/'||back_id||'.jpg','back.jpg','Test');
  body:=jsonb_build_object('id',record_id,'store_code',store_code_value,'ticket_code',code,'start_repair',true,
    'snapshot',jsonb_build_object('profile','mobile','condition_notes','Original cracked glass; device returned with case','tests',jsonb_build_object('Display','Fail','Charging','Pass','Case and accessories present','Yes'),'front_photo_id',photo_id,'back_photo_id',back_id,'test_notes','New handover inspection'),
    'photo_ids',jsonb_build_array(photo_id,back_id),'price','0','depositPaid',0,'intake',jsonb_build_object('password','do-not-apply'));
  result:=public.receive_pos_repair_device(token,body);
  select * into ticket_after from public.pos_repair_tickets where id=ticket_before.id;
  assert ticket_after.device_in_store and ticket_after.status='repairing';
  assert ticket_after.intake=ticket_before.intake,'Original intake changed';
  assert ticket_after.price=ticket_before.price,'Original price changed';
  assert result#>'{ticket,depositPaid}'=baseline->'depositPaid','Paid deposit changed';
  assert result#>'{ticket,balanceDue}'=baseline->'balanceDue','Balance changed';
  assert result#>'{ticket,invoiceHistory}'=baseline->'invoiceHistory','Invoices changed';
  assert (select count(*) from public.pos_repair_ticket_updates where repair_ticket_id=ticket_before.id)=count_before+2,'Earlier photos changed';
  result:=public.receive_pos_repair_device(token,body);
  assert (select count(*) from public.pos_repair_device_receivings where id=record_id)=1,'Retry duplicated record';
  rows:=public.get_pos_repair_device_receivings(token,jsonb_build_object('store_code',store_code_value,'ticket_code',code));
  assert exists(select 1 from jsonb_array_elements(rows->'receivings') r where r->>'id'=record_id::text and r#>>'{photos,0,id}'=photo_id::text),'Photo not associated with handover';
  -- A second inspection appends; it does not replace the first one.
  body:=body||jsonb_build_object('id',second_id,'start_repair',false,
    'snapshot',jsonb_build_object('profile','mobile','condition_notes','Second visit','tests',jsonb_build_object('Display','Not tested'),'cannot_test_reason','Cannot power on','front_photo_id',photo_id,'back_photo_id',back_id));
  result:=public.receive_pos_repair_device(token,body);
  assert (select snapshot->>'condition_notes' from public.pos_repair_device_receivings where id=record_id)='Original cracked glass; device returned with case';
  assert (select status from public.pos_repair_tickets where id=ticket_before.id)='repairing';
  denied:=false;
  begin perform public.receive_pos_repair_device(token,body||jsonb_build_object('snapshot',body->'snapshot'||jsonb_build_object('condition_notes','overwrite attempt')));
  exception when others then denied:=sqlerrm='Receiving ID already used with different details';end;
  assert denied,'Saved snapshot was overwritten';
  denied:=false;
  begin perform public.receive_pos_repair_device(token,body||jsonb_build_object('id',extensions.gen_random_uuid(),'photo_ids',jsonb_build_array(photo_id,back_id,other_photo_id)));
  exception when others then denied:=sqlerrm='A receiving photo is missing or belongs to another ticket';end;
  assert denied,'Missing photo accepted';
  -- No photos, one side only, or the same photo for both sides is rejected.
  for bad in select * from (values
    (body||jsonb_build_object('photo_ids','[]'::jsonb)),
    (body||jsonb_build_object('snapshot',((body->'snapshot')-'front_photo_id'-'back_photo_id')||'{"no_photos_reason":"Camera unavailable"}'::jsonb)),
    (body||jsonb_build_object('snapshot',(body->'snapshot')-'back_photo_id')),
    (body||jsonb_build_object('snapshot',body->'snapshot'||jsonb_build_object('back_photo_id',photo_id)))
  ) cases(payload) loop
    denied:=false;
    begin perform public.receive_pos_repair_device(token,bad.payload||jsonb_build_object('id',extensions.gen_random_uuid()));
    exception when others then
      if sqlerrm not like 'Take a front photo and a back photo%' then raise exception 'Unexpected photo error: %',sqlerrm; end if;
      denied:=true;end;
    assert denied,'Handover without front and back photos accepted';
  end loop;
  denied:=false;
  begin perform public.receive_pos_repair_device(token,body||jsonb_build_object('id',extensions.gen_random_uuid(),'snapshot',(body->'snapshot')-'cannot_test_reason'));
  exception when others then
    if sqlerrm <> 'Explain why some tests could not be completed' then raise exception 'Unexpected validation error: %',sqlerrm; end if;
    denied:=true;end;
  assert denied,'Missing cannot-test reason accepted';
  if other_code is not null then
    denied:=false;
    begin perform public.receive_pos_repair_device(token,body||jsonb_build_object('id',extensions.gen_random_uuid(),'ticket_code',other_code));
    exception when others then denied:=sqlerrm='Repair ticket belongs to another store';end;
    assert denied,'Cross-store ticket accepted';
  end if;
  update public.pos_repair_tickets set closed_at=now() where id=ticket_before.id;
  denied:=false;
  begin perform public.receive_pos_repair_device(token,body||jsonb_build_object('id',extensions.gen_random_uuid()));
  exception when others then denied:=sqlerrm='Reopen this repair before receiving its device';end;
  assert denied,'Closed repair accepted';
  result:=public.receive_pos_repair_device(token,body);
  assert (select closed_at is not null from public.pos_repair_tickets where id=ticket_before.id),'Retry reopened a closed repair';
  assert not has_function_privilege('anon','public.receive_pos_repair_device(text,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.get_pos_repair_device_receivings(text,jsonb)','execute');
  assert not has_table_privilege('authenticated','public.pos_repair_device_receivings','update');
  assert not has_table_privilege('service_role','public.pos_repair_device_receivings','update');
  insert into receiving_test_result values('receiving, retry, preserved intake/deposit/invoices/photos, append history, validation, store and closed guards',true);
end;
$$;
select * from receiving_test_result;
rollback;
