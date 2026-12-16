-- Requires one available device and two trading stores. Roll back all fixture writes.
begin;
do $test$
declare
 d public.pos_used_devices%rowtype;
 src text;
 dest public.store_locations%rowtype;
 ord bigint;
 ln bigint;
 paid numeric;
 refund bigint;
begin
 select u.* into strict d from public.pos_used_devices u join public.store_locations s on s.id=u.store_id
 where s.active and not s.is_test and s.store_code <> 'warehouse' and u.status='ready_for_sale'
 and u.sale_price>1 and not public.pos_used_device_online_hold_active(u)
 and not exists(select from public.pos_used_device_transfers where device_id=u.id and status='in_transit')
 limit 1 for update of u;
 select store_code into src from public.store_locations where id=d.store_id;
 select * into strict dest from public.store_locations where active and not is_test and store_code <> 'warehouse' and id<>d.store_id limit 1;
 foreach paid in array array[0,1,d.sale_price] loop
 begin
 insert into public.pos_sales_orders(order_code,store_id,business_date,staff_name,payment_method,total,order_payload,invoice_number,amount_paid,payment_status)
 values('TEST-'||gen_random_uuid(),dest.id,current_date,'Test','cash',d.sale_price,'{}',999999991,paid,case when paid<d.sale_price then 'deposit' else 'paid' end) returning id into ord;
 insert into public.pos_sales_order_lines(sales_order_id,line_number,line_type,name,quantity,unit_price,line_total,line_payload)
 values(ord,1,'product','test',1,d.sale_price,d.sale_price,jsonb_build_object('is_used_device',true,'used_device_id',d.device_code,'source_store_code',src,'checkout_store_code',dest.store_code)) returning id into ln;
 if paid=0 or not exists(select from public.pos_used_device_transfers where sale_line_id=ln and from_store_id=d.store_id and to_store_id=dest.id and device_snapshot->>'status'='sold' and status='in_transit')
 or not exists(select from public.pos_used_device_transactions where related_sales_order_line_id=ln and store_id=dest.id and transaction_type='sale')
 or not exists(select from public.pos_used_devices where id=d.id and sold_order_line_id=ln and status='sold')
 then raise exception 'Bad checkout'; end if;
 begin
   insert into public.pos_sales_order_lines(sales_order_id,line_number,line_type,name,quantity,unit_price,line_total,line_payload)
   select ord,2,line_type,name,quantity,unit_price,line_total,line_payload from public.pos_sales_order_lines where id=ln;
   raise exception 'Duplicate sale succeeded';
 exception when others then if sqlerrm not like 'Used device is no longer available%' then raise; end if;
 end;
 insert into public.pos_sales_refunds(refund_code,sales_order_id,store_id,staff_name,method,reason,amount)
 values('TEST-REFUND-'||gen_random_uuid(),ord,dest.id,'Test','Cash','Test return',paid) returning id into refund;
 insert into public.pos_sales_refund_lines(refund_id,sales_order_line_id,amount,returned_quantity) values(refund,ln,paid,1);
 if not exists(select from public.pos_used_device_transfers where sale_line_id=ln and status='cancelled')
 or not exists(select from public.pos_used_devices where id=d.id and status='inspection' and store_id=d.store_id)
 then raise exception 'Return left an active transfer'; end if;
 raise exception 'reset test' using errcode='Z9999';
 exception when sqlstate 'Z9999' then null;
 when others then if paid<>0 or sqlerrm not like 'Payment required%' then raise; end if;
 end;
 end loop;
end;
$test$;
rollback;
