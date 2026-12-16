begin;
do $test$
declare
  sid bigint;
  person bigint;
  item bigint;
  token text := gen_random_uuid()::text;
  shift_key text := 'check-'||gen_random_uuid();
  args jsonb;
  prepared jsonb;
  saved jsonb;
  lines jsonb;
  shop text := 'check'||substr(md5(token),1,8);
  workday date := (now() at time zone 'Australia/Brisbane')::date;
begin
  insert into public.store_locations(store_code,store_name,active,is_test) values(shop,shop,true,true) returning id into sid;
  insert into public.staff_directory(display_name,default_store_id,credentials_initialized_at,email) values(shop,sid,now(),shop||'@example.invalid') returning id into person;
  insert into public.staff_store_assignments(store_id,staff_id,is_primary) values(sid,person,true) on conflict do nothing;
  insert into public.staff_sessions(staff_id,session_hash,token_digest,expires_at)
    values(person,extensions.crypt(token,extensions.gen_salt('bf')),encode(extensions.digest(token,'sha256'),'hex'),now()+interval '1 minute');
  insert into public.pos_store_shifts(shift_code,store_id,business_date,opened_by,last_staff_name,current_staff_name,opening_cash_total,opening_confirmed_at)
    values(shift_key,sid,workday,shop,shop,shop,226,now());
  insert into public.lcd_inventory_items(store_id,model_name,variant_name,category_key,current_qty)
    values(sid,shop,'test','iphone',8) returning id into item;
  insert into public.pos_used_device_acquisitions(acquisition_code,store_id,shift_id,seller_name,seller_phone,
    seller_address,seller_id_type,seller_id_reference,seller_age_confirmed,seller_is_owner,acquisition_statement,
    ownership_declaration,payout_method,payout_amount,declaration_text,acquired_by)
    values(shift_key,sid,shift_key,'fixture','','','test','fixture',true,true,true,true,'Cash',50,'fixture',shop);
  args := jsonb_build_object('store_code',shop,'staff_name',shop,'shift_id',shift_key,'action','prepare');
  prepared := public.pos_daily_close(token,args);
  if prepared->>'staff' is distinct from shop then raise exception 'wrong actor'; end if;
  begin
    perform public.pos_daily_close(token,args||'{"store_code":"parkridge"}');
    raise exception 'wrong store accepted' using errcode='Z9999';
  exception when others then if sqlstate='Z9999' then raise; end if;
  end;
  lines := jsonb_build_array(jsonb_build_object('inventory_item_id',item,'quantity',2,'action_type','sold'));
  args := args||jsonb_build_object('action','submit','submission_id',gen_random_uuid(),'version',prepared->>'version',
    'cash_counts','{"100":4,"20":3}'::jsonb,'actual','{"card":12,"afterpay":0,"cnyPay":0,"bankTransfer":0}'::jsonb,
    'report',jsonb_build_object('timesheet_lines',jsonb_build_array(jsonb_build_object('name',shop,'start_time',9,'end_time',18,'break_time',0.5)),
      'lcd_lines',lines,'repair_lines',prepared->'repairs','device_sales_lines',prepared->'sales','device_buyback_lines',prepared->'buybacks',
      'cash_expense_lines','[{"reference":"taxi","amount":10,"origin":"extra","expense":"taxi"}]'::jsonb));
  begin
    perform public.pos_daily_close(token,jsonb_set(args,'{report,lcd_lines}',lines||lines));
    raise exception 'duplicate accepted' using errcode='Z9999';
  exception when others then if sqlerrm not like 'Check duplicate%' then raise; end if;
  end;
  begin
    perform public.pos_daily_close(token,jsonb_set(args,'{version}','"old"'));
    raise exception 'stale accepted' using errcode='Z9999';
  exception when others then if sqlerrm not like 'Sales or report changed%' then raise; end if;
  end;
  saved := public.pos_daily_close(token,args);
  if (saved->'actual'->>'cash')::numeric<>234 or (saved->'system'->>'cash')::numeric<>-60
     or not (public.pos_daily_close(token,args)->>'retry')::boolean then raise exception 'amount or retry failed'; end if;
  if (select current_qty from public.lcd_inventory_items where id=item)<>6
    or (select count(*) from public.daily_report_submissions where store_id=sid)<>1
    or (select status from public.pos_store_shifts where shift_code=shift_key)<>'closed' then raise exception 'atomic close failed'; end if;
  if (select (end_of_day_json->>'expense_total')::numeric from public.daily_report_submissions where store_id=sid)<>60 then raise exception 'duplicate buyback'; end if;
  shift_key := 'second-'||gen_random_uuid();
  insert into public.pos_store_shifts(shift_code,store_id,business_date,opened_by,last_staff_name,current_staff_name,opening_cash_total,opening_confirmed_at)
    values(shift_key,sid,workday,shop,shop,shop,226,now());
  args := args||jsonb_build_object('shift_id',shift_key,'action','prepare');
  prepared := public.pos_daily_close(token,args);
  if prepared->>'existing' is null then raise exception 'missing previous report'; end if;
  saved := public.pos_daily_close(token,args||jsonb_build_object('action','submit','version',prepared->>'version','submission_id',gen_random_uuid()));
  if (saved->'system'->>'cash')::numeric<>0 or (select current_qty from public.lcd_inventory_items where id=item)<>6
    then raise exception 'reopened shift duplicate'; end if;
end;
$test$;
rollback;
