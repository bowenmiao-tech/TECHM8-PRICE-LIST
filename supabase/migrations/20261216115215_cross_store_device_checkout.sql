-- Keep custody at the sending store until the normal photo receipt.
alter table public.pos_used_device_transfers
  add column sale_line_id bigint unique references public.pos_sales_order_lines(id),
  add column sale_acknowledged_at timestamptz,
  add column sale_acknowledged_by bigint;
create index pos_transfer_unacknowledged_sales on public.pos_used_device_transfers(from_store_id,sent_at desc)
  where sale_line_id is not null and sale_acknowledged_at is null and status <> 'cancelled';

CREATE OR REPLACE FUNCTION public.prepare_pos_used_device_sale_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  device_row public.pos_used_devices%rowtype;
  order_row public.pos_sales_orders%rowtype;
  device_code_value text;
begin
  if lower(coalesce(new.line_payload->>'is_used_device', 'false')) <> 'true' then return new; end if;

  device_code_value := coalesce(
    nullif(trim(new.line_payload->>'used_device_id'), ''),
    nullif(regexp_replace(new.product_id, '^used-', ''), new.product_id)
  );
  if device_code_value is null then raise exception 'Used device id is required'; end if;

  select * into order_row from public.pos_sales_orders where id = new.sales_order_id;
  select * into device_row
  from public.pos_used_devices device
  where device.device_code = device_code_value
  for update;
  if not found then raise exception 'Used device not found'; end if;
  if device_row.store_id <> order_row.store_id then
    if not exists (
      select 1 from public.store_locations src, public.store_locations dest
      where src.id = device_row.store_id and dest.id = order_row.store_id
        and src.active and dest.active and not src.is_test and not dest.is_test
        and src.store_code <> 'warehouse' and dest.store_code <> 'warehouse'
        and src.store_code = new.line_payload->>'source_store_code'
        and dest.store_code = new.line_payload->>'checkout_store_code'
    ) then raise exception 'Confirm the current device and checkout stores again'; end if;
    if coalesce(order_row.amount_paid,0) <= 0 then raise exception 'Payment required for a cross-store device'; end if;
    if round(new.unit_price,2) is distinct from round(device_row.sale_price,2) then
      raise exception 'Device price changed. Refresh and confirm the device again';
    end if;
  elsif coalesce(new.line_payload->>'source_store_code','') <> '' then
    raise exception 'Device location changed. Refresh and confirm the device again';
  end if;
  if device_row.status <> 'ready_for_sale' then raise exception 'Used device is no longer available for sale'; end if;
  if public.pos_used_device_online_hold_active(device_row) then
    raise exception 'This device is reserved for website order %. Take payment for that order in the website admin, or cancel it there first', device_row.online_order_code;
  end if;
  if exists (
    select 1 from public.pos_used_device_transfers device_transfer
    where device_transfer.device_id = device_row.id and device_transfer.status = 'in_transit'
  ) then
    raise exception 'This device is in transit to another store and cannot be sold';
  end if;
  if new.quantity <> 1 then raise exception 'Used devices can only be sold once per line'; end if;
  if round(new.unit_price, 2) <= 0 then raise exception 'Used device sale price must be above zero'; end if;
  if round(new.unit_price, 2) > round(device_row.sale_price, 2) then
    raise exception 'Used device price cannot exceed the approved sale price';
  end if;

  new.line_type := 'used_device';
  new.used_device_id := device_row.id;
  new.product_id := 'used-' || device_row.device_code;
  new.sku := device_row.device_code;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.complete_pos_used_device_sale_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  transfer_value text;
  destination public.store_locations%rowtype;
  device_row public.pos_used_devices%rowtype;
  order_row public.pos_sales_orders%rowtype;
begin
  if new.used_device_id is null then return new; end if;
  select * into order_row from public.pos_sales_orders where id = new.sales_order_id;

  update public.pos_used_devices
  set status = 'sold',
      sold_order_id = order_row.id,
      sold_order_line_id = new.id,
      sold_at = order_row.created_at,
      updated_by = order_row.staff_name
  where id = new.used_device_id
  returning * into device_row;

  insert into public.pos_used_device_transactions (
    transaction_code, device_id, store_id, transaction_type, from_status,
    to_status, amount, payment_method, related_sales_order_id,
    related_sales_order_line_id, staff_name, counterparty_name,
    counterparty_phone, notes, transaction_payload
  ) values (
    'UDTX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
    device_row.id, order_row.store_id, 'sale', 'ready_for_sale', 'sold',
    new.line_total, order_row.payment_method, order_row.id, new.id,
    order_row.staff_name, order_row.customer_name, order_row.customer_phone,
    'Used device sold on invoice #' || order_row.invoice_number,
    jsonb_build_object('buyer_address', coalesce(new.line_payload->>'buyer_address', ''))
  );
  if device_row.store_id <> order_row.store_id then
    select * into strict destination from public.store_locations where id = order_row.store_id;
    transfer_value := 'DTR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
    insert into public.pos_used_device_transfers (
      transfer_code, device_id, from_store_id, to_store_id, status, sale_line_id,
      sent_by, sent_note, device_snapshot
    ) values (
      transfer_value, device_row.id, device_row.store_id, order_row.store_id, 'in_transit', new.id,
      order_row.staff_name, 'Cross-store sale · Invoice #' || order_row.invoice_number,
      jsonb_build_object('status','sold','brand',device_row.brand,'model',device_row.model,
        'variant',device_row.variant,'storage',device_row.storage,'color',device_row.color,
        'imei',device_row.imei,'serial_number',device_row.serial_number,
        'condition_grade',device_row.condition_grade,'sale_price',device_row.sale_price,
        'sale_invoice',order_row.invoice_number,'payment_status',order_row.payment_status)
    );
    insert into public.pos_used_device_transactions (
      transaction_code, device_id, store_id, transaction_type, from_status, to_status,
      amount, payment_method, staff_name, counterparty_name, counterparty_phone, notes, transaction_payload
    ) values (
      'UDTX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
      device_row.id, device_row.store_id, 'transfer_out', 'sold', 'sold',
      0, '', order_row.staff_name, destination.store_name, '', 'Cross-store sale · Invoice #' || order_row.invoice_number,
      jsonb_build_object('transfer_code', transfer_value, 'to_store_code', destination.store_code)
    );
  end if;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.cancel_pos_used_device_transfer(session_token text, payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor jsonb;
  acting_store_id bigint;
  transfer_row public.pos_used_device_transfers%rowtype;
  device_row public.pos_used_devices%rowtype;
  to_store public.store_locations%rowtype;
  reason_value text := left(btrim(coalesce(payload->>'reason', '')), 500);
begin
  if jsonb_typeof(payload) <> 'object' then raise exception 'Payload must be an object'; end if;

  actor := public.pos_authorized_actor(
    session_token,
    coalesce(payload->>'store_code', ''),
    nullif(btrim(coalesce(payload->>'staff_name', '')), '')
  );
  if not public.is_valid_staff_session(session_token) then raise exception 'Invalid session'; end if;
  acting_store_id := (actor->>'store_id')::bigint;

  select * into transfer_row
  from public.pos_used_device_transfers
  where transfer_code = btrim(coalesce(payload->>'transfer_code', ''))
  for update;
  if not found then raise exception 'Transfer not found'; end if;
  if transfer_row.status <> 'in_transit' then
    raise exception 'This transfer was already %', transfer_row.status;
  end if;

  if transfer_row.from_store_id <> acting_store_id then
    raise exception 'Only the sending store can cancel this transfer';
  end if;
  if transfer_row.sale_line_id is not null then
    raise exception 'Return the sold device on its invoice instead';
  end if;
  if reason_value = '' then raise exception 'A reason is required to cancel a transfer'; end if;

  select * into to_store from public.store_locations where id = transfer_row.to_store_id;

  update public.pos_used_device_transfers
  set status = 'cancelled',
      cancelled_by = actor->>'staff_name',
      cancelled_at = now(),
      cancel_reason = reason_value,
      updated_at = now()
  where id = transfer_row.id
  returning * into transfer_row;

  select * into device_row from public.pos_used_devices where id = transfer_row.device_id;

  insert into public.pos_used_device_transactions (
    transaction_code, device_id, store_id, transaction_type, from_status, to_status,
    amount, payment_method, staff_name, counterparty_name, counterparty_phone,
    notes, transaction_payload
  ) values (
    'UDTX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
    device_row.id, acting_store_id, 'transfer_cancelled', device_row.status, device_row.status,
    0, '', actor->>'staff_name', to_store.store_name, '',
    'Transfer to ' || to_store.store_name || ' cancelled: ' || reason_value,
    jsonb_build_object(
      'transfer_code', transfer_row.transfer_code,
      'to_store_code', to_store.store_code
    )
  );

  return jsonb_build_object(
    'ok', true,
    'transfer', public.pos_used_device_transfer_payload(transfer_row)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.return_refunded_pos_used_device()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sales_line public.pos_sales_order_lines%rowtype;
  refund_row public.pos_sales_refunds%rowtype;
  device_row public.pos_used_devices%rowtype;
  returned_total integer;
  refunded_total numeric(12,2);
begin
  select * into sales_line from public.pos_sales_order_lines where id = new.sales_order_line_id;
  if sales_line.used_device_id is null then return new; end if;

  select
    coalesce(sum(returned_quantity), 0),
    round(coalesce(sum(amount), 0), 2)
  into returned_total, refunded_total
  from public.pos_sales_refund_lines
  where sales_order_line_id = sales_line.id;
  if returned_total < 1 then return new; end if;

  select * into refund_row from public.pos_sales_refunds where id = new.refund_id;
  update public.pos_used_devices
  set status = 'inspection',
      sold_order_id = null,
      sold_order_line_id = null,
      sold_at = null,
      updated_by = refund_row.staff_name
  where id = sales_line.used_device_id
    and status = 'sold'
    and sold_order_line_id = sales_line.id
  returning * into device_row;

  if found then
    update public.pos_used_device_transfers
    set status = 'cancelled', cancelled_by = refund_row.staff_name, cancelled_at = now(),
        cancel_reason = 'Sale returned', updated_at = now()
    where sale_line_id = sales_line.id and status = 'in_transit';
    insert into public.pos_used_device_transactions (
      transaction_code, device_id, store_id, transaction_type, from_status,
      to_status, amount, payment_method, related_sales_order_id,
      related_sales_order_line_id, staff_name, counterparty_name,
      counterparty_phone, notes, transaction_payload
    ) values (
      'UDTX-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
      device_row.id, device_row.store_id, 'refund_return', 'sold', 'inspection',
      refunded_total, refund_row.method, sales_line.sales_order_id, sales_line.id,
      refund_row.staff_name, '', '', 'Returned device moved back to inspection',
      jsonb_build_object('refund_code', refund_row.refund_code, 'reason', refund_row.reason)
    );
  end if;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.pos_used_device_network_payload(device_row pos_used_devices)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', device_row.device_code,
    'device_code', device_row.device_code,
    'store_code', store_location.store_code,
    'store_name', store_location.store_name,
    'category', device_row.category,
    'brand', device_row.brand,
    'model', device_row.model,
    'variant', device_row.variant,
    'color', device_row.color,
    'storage', device_row.storage,
    'imei', device_row.imei,
    'serial_number', device_row.serial_number,
    'condition_grade', device_row.condition_grade,
    'battery_health', device_row.battery_health,
    'clean_check_status', device_row.clean_check_status,
    'sale_price', device_row.sale_price,
    'online_hold', public.pos_used_device_online_hold_active(device_row),
    'status', device_row.status,
    'notes', device_row.notes,
    'photo_urls', device_row.photo_urls,
    'website_status', device_row.website_status,
    'acquired_at', device_row.acquired_at,
    'ready_at', device_row.ready_at,
    'updated_at', device_row.updated_at,
    'transfer', case
      when active_transfer.id is null then null
      else jsonb_build_object(
        'transfer_code', active_transfer.transfer_code,
        'status', active_transfer.status,
        'from_store_code', from_store.store_code,
        'from_store_name', from_store.store_name,
        'to_store_code', to_store.store_code,
        'to_store_name', to_store.store_name,
        'sent_by', active_transfer.sent_by,
        'sent_at', active_transfer.sent_at,
        'sent_note', active_transfer.sent_note
      )
    end
  )
  from public.store_locations store_location
  left join lateral (
    select transfer.*
    from public.pos_used_device_transfers transfer
    where transfer.device_id = device_row.id and transfer.status = 'in_transit'
    limit 1
  ) active_transfer on true
  left join public.store_locations from_store on from_store.id = active_transfer.from_store_id
  left join public.store_locations to_store on to_store.id = active_transfer.to_store_id
  where store_location.id = device_row.store_id;
$function$;
CREATE OR REPLACE FUNCTION public.get_pos_notification_tasks(session_token text, target_store_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  access jsonb := public.verify_staff_store_access(session_token, target_store_code);
  store_id_value bigint;
  tracker_form jsonb;
  tracker jsonb;
  listings jsonb;
begin
  if not coalesce((access->>'allowed')::boolean, false) then
    raise exception 'Store access denied';
  end if;

  select id into strict store_id_value
  from public.store_locations where store_code = access->>'store_code';

  tracker_form := public.get_lcd_inventory_count_form(session_token, access->>'store_code');
  if tracker_form->'current_week_submission' = 'null'::jsonb
     and jsonb_array_length(tracker_form->'items') > 0 then
    tracker := jsonb_build_object(
      'week_start', tracker_form->>'week_start',
      'reset_id', coalesce((
        select submission_id from public.pos_tracker_resets
        where store_id = store_id_value and week_start = (tracker_form->>'week_start')::date
      ), 0)
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'device_code', device.device_code,
    'name', concat_ws(' ', device.brand, device.model, device.storage, device.color),
    'blockers', missing.blockers,
    'created_at', device.acquired_at
  ) order by device.acquired_at desc), '[]'::jsonb)
  into listings
  from public.pos_used_devices device
  cross join lateral (select public.pos_used_device_listing_blockers(device.id) as blockers) missing
  where device.store_id = store_id_value
    and device.status in ('inspection', 'ready_for_sale')
    and device.website_status = 'not_published'
    and cardinality(missing.blockers) > 0;

  return jsonb_build_object('ok', true, 'tracker', tracker, 'listings', listings,
    'cross_store_sales', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'transfer_code', t.transfer_code, 'device_code', d.device_code,
        'name', concat_ws(' ', d.brand,d.model,d.storage,d.color),
        'identifier', coalesce(nullif(d.imei,''), d.serial_number),
        'sold_by', t.sent_by, 'to_store_name', dest.store_name,
        'invoice_number', t.device_snapshot->>'sale_invoice',
        'payment_status', t.device_snapshot->>'payment_status', 'sent_at', t.sent_at
      ) order by t.sent_at desc),'[]'::jsonb)
      from public.pos_used_device_transfers t
      join public.store_locations dest on dest.id = t.to_store_id
      join public.pos_used_devices d on d.id = t.device_id and d.sold_order_line_id = t.sale_line_id
      where t.from_store_id = store_id_value and t.sale_line_id is not null
        and t.status <> 'cancelled' and t.sale_acknowledged_at is null
    ));

end;
$function$;

create function public.acknowledge_pos_device_sale(session_token text, target_store_code text, target_transfer_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor jsonb := public.pos_authorized_actor(session_token, target_store_code, null);
begin
  if not public.is_valid_staff_session(session_token) then raise exception 'Invalid session'; end if;
  update public.pos_used_device_transfers
  set sale_acknowledged_at = coalesce(sale_acknowledged_at, now()),
      sale_acknowledged_by = coalesce(sale_acknowledged_by, (actor->>'staff_id')::bigint)
  where transfer_code = target_transfer_code and from_store_id = (actor->>'store_id')::bigint
    and sale_line_id is not null and status <> 'cancelled';
  if not found then raise exception 'Sale notice unavailable at this store'; end if;
  return jsonb_build_object('ok',true);
end;
$$;
revoke all on function public.acknowledge_pos_device_sale(text,text,text) from public,anon,authenticated;
grant execute on function public.acknowledge_pos_device_sale(text,text,text) to anon,authenticated;
