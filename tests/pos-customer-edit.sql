begin;
do $$
declare
  token text := extensions.gen_random_uuid()::text;
  staff_id_value bigint;
  staff_name_value text;
  store_code_value text;
  code text := 'TEST-CUSTOMER-EDIT-' || extensions.gen_random_uuid()::text;
  other_code text := 'TEST-CUSTOMER-OTHER-' || extensions.gen_random_uuid()::text;
  result jsonb;
  denied boolean := false;
  extra_phone text := '999' || floor(random()*1000000000000)::bigint::text;
  main_phone text := '998' || floor(random()*1000000000000)::bigint::text;
  other_phone text := '997' || floor(random()*1000000000000)::bigint::text;
begin
  select staff.id, staff.display_name, store.store_code into staff_id_value, staff_name_value, store_code_value
  from public.staff_directory staff join public.store_locations store on store.id=staff.default_store_id
  where staff.active and store.active and store.store_code <> 'warehouse' limit 1;
  assert staff_id_value is not null;
  insert into public.staff_sessions(staff_id, session_hash, token_digest, expires_at)
  values(staff_id_value, extensions.crypt(token, extensions.gen_salt('bf')), encode(extensions.digest(token,'sha256'),'hex'), now()+interval '5 minutes');
  perform public.upsert_pos_customer(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',code,'first_name','Profile Test','phone',main_phone));
  perform public.upsert_pos_customer(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',other_code,'first_name','Other Test','phone',other_phone));
  result := public.update_pos_customer_profile(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',code,'first_name','Updated','last_name','Customer','email','smarty@example.com','extra_phones',jsonb_build_array(extra_phone)));
  assert result#>>'{customer,first_name}' = 'Updated';
  assert result#>>'{customer,email}' = 'smarty@example.com';
  assert result#>>'{customer,phone}' = main_phone;
  assert result#>>'{customer,extra_phones,0}' = extra_phone;
  result := public.search_pos_customers(token,store_code_value,extra_phone,100);
  assert result#>>'{customers,0,id}' = code, 'Extra phone search failed';
  begin
    perform public.update_pos_customer_profile(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',code,'first_name','Updated','email','invalid','extra_phones','[]'::jsonb));
  exception when others then denied := sqlerrm = 'Email address is not valid'; end;
  assert denied, 'Invalid email accepted';
  denied := false;
  begin
    perform public.update_pos_customer_profile(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',code,'first_name','Updated','extra_phones',jsonb_build_array(other_phone)));
  exception when others then denied := sqlerrm like 'Phone number % already belongs to customer %'; end;
  assert denied, 'Other customer phone accepted';
  result := public.update_pos_customer_profile(token,jsonb_build_object('store_code',store_code_value,'staff_name',staff_name_value,'id',code,'first_name','Updated','extra_phones','[]'::jsonb));
  assert result#>'{customer,extra_phones}' = '[]'::jsonb;
  assert result#>>'{customer,phone}' = main_phone;
  denied := false;
  begin
    perform public.update_pos_customer_profile('invalid',jsonb_build_object('store_code',store_code_value,'id',code,'first_name','Unauthorized'));
  exception when others then denied := true; end;
  assert denied;
  assert not has_function_privilege('anon','public.update_pos_customer_profile(text,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.update_pos_customer_profile(text,jsonb)','execute');
end;
$$;
rollback;
