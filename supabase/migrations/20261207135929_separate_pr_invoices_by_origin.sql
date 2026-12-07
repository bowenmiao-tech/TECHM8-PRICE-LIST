CREATE OR REPLACE FUNCTION public.pos_sales_order_payload(order_row pos_sales_orders)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  checkout jsonb;
  parts jsonb;
  combined jsonb;
  combined_items jsonb;
  combined_payments jsonb;
  combined_refunds jsonb;
  total_value numeric;
  paid_value numeric;
  balance_value numeric;
  refunded_value numeric;
  refundable_value numeric;
begin
  checkout := public.pos_sales_order_checkout_payload(order_row) - 'invoice';
  if order_row.store_id = 2 then
    checkout := checkout || jsonb_build_object('invoice_source_label',
      case when order_row.order_code like 'RD-PR-INV-%' then 'Old · RepairDesk' else 'New · POS' end);
  end if;
  if not exists (select 1 from public.pos_sales_orders other
    where other.store_id = order_row.store_id
      and other.invoice_number = order_row.invoice_number
      and (order_row.store_id <> 2 or
        (other.order_code like 'RD-PR-INV-%') = (order_row.order_code like 'RD-PR-INV-%')) and other.id <> order_row.id) then
    return checkout;
  end if;

  select jsonb_agg((public.pos_sales_order_checkout_payload(part) - 'invoice')
      || jsonb_build_object('invoice_part', part.invoice_part)
      order by part.invoice_part, part.created_at, part.id),
    sum(part.total), sum(part.amount_paid),
    sum(greatest(part.total - part.amount_paid, 0))
    into parts, total_value, paid_value, balance_value
  from public.pos_sales_orders part
  where part.store_id = order_row.store_id and part.invoice_number = order_row.invoice_number
      and (order_row.store_id <> 2 or
        (part.order_code like 'RD-PR-INV-%') = (order_row.order_code like 'RD-PR-INV-%'));

  select coalesce(jsonb_agg(item.value || jsonb_build_object(
      'checkout_number', part.ordinality, 'checkout_at', part.value->'created_at',
      'checkout_order_id', part.value->'id') order by part.ordinality, item.ordinality), '[]'::jsonb)
    into combined_items
  from jsonb_array_elements(parts) with ordinality part(value, ordinality)
  cross join lateral jsonb_array_elements(part.value->'items') with ordinality item(value, ordinality);

  select coalesce(jsonb_agg(payment.value || jsonb_build_object(
      'checkout_number', part.ordinality, 'checkout_order_id', part.value->'id')
      order by part.ordinality, payment.ordinality), '[]'::jsonb)
    into combined_payments
  from jsonb_array_elements(parts) with ordinality part(value, ordinality)
  cross join lateral jsonb_array_elements(part.value->'payments') with ordinality payment(value, ordinality);

  select coalesce(jsonb_agg(refund.value || jsonb_build_object(
      'checkout_number', part.ordinality, 'checkout_order_id', part.value->'id')
      order by part.ordinality, refund.ordinality), '[]'::jsonb)
    into combined_refunds
  from jsonb_array_elements(parts) with ordinality part(value, ordinality)
  cross join lateral jsonb_array_elements(part.value->'refunds') with ordinality refund(value, ordinality);

  select coalesce(sum((part->>'refund_total')::numeric), 0),
    coalesce(sum((part->>'refundable_total')::numeric), 0)
    into refunded_value, refundable_value from jsonb_array_elements(parts) part;

  combined := (parts->0) || jsonb_build_object('invoice_source_label', checkout->'invoice_source_label',
    'checkouts', parts, 'items', combined_items, 'payments', combined_payments,
    'refunds', combined_refunds, 'total', total_value, 'amount_paid', paid_value,
    'balance_due', balance_value, 'refund_total', refunded_value,
    'refundable_total', refundable_value,
    'payment_status', case when balance_value > 0 then 'deposit' else 'paid' end,
    'refund_status', case when refunded_value <= 0 then 'paid'
      when refundable_value > 0 then 'partially_refunded' else 'refunded' end);
  -- Keep checkout amounts at the top level for every existing write/RPC caller.
  return checkout || jsonb_build_object('invoice', combined);
end;
$function$;
CREATE OR REPLACE FUNCTION public.search_pos_sales_orders(session_token text, target_store_code text, search_query text DEFAULT ''::text, result_limit integer DEFAULT 100, result_offset integer DEFAULT 0, date_from date DEFAULT NULL::date, date_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  access_result jsonb;
  selected_store public.store_locations%rowtype;
  orders_payload jsonb;
  query_value text := trim(coalesce(search_query, ''));
  phone_query text := regexp_replace(coalesce(search_query, ''), '[^0-9]', '', 'g');
  safe_limit integer := least(greatest(coalesce(result_limit, 100), 1), 200);
  safe_offset integer := greatest(coalesce(result_offset, 0), 0);
begin
  access_result := public.verify_staff_store_access(session_token, target_store_code);
  if not coalesce((access_result->>'ok')::boolean, false)
    or not coalesce((access_result->>'allowed')::boolean, false) then
    raise exception '%', coalesce(access_result->>'message', 'Store access denied');
  end if;
  if date_from is not null and date_to is not null and date_from > date_to then
    raise exception 'Start date must not be after end date';
  end if;

  select * into selected_store
  from public.store_locations store_location
  where store_location.active = true
    and store_location.store_code = lower(trim(coalesce(target_store_code, '')))
    and store_location.store_code <> 'warehouse';
  if not found then raise exception 'Store not found'; end if;

  select coalesce(
    jsonb_agg(public.pos_sales_order_payload(sales_order) order by sales_order.created_at desc),
    '[]'::jsonb
  ) into orders_payload
  from (
    select grouped.* from (
    select distinct on (sales_order.invoice_number, (sales_order.store_id = 2 and sales_order.order_code like 'RD-PR-INV-%')) sales_order.*
    from public.pos_sales_orders sales_order
    where sales_order.store_id = selected_store.id
      and (date_from is null or sales_order.business_date >= date_from)
      and (date_to is null or sales_order.business_date <= date_to)
      and (
        query_value = ''
        or sales_order.invoice_number::text ilike '%' || query_value || '%'
        or sales_order.order_code ilike '%' || query_value || '%'
        or sales_order.customer_name ilike '%' || query_value || '%'
        or sales_order.customer_phone ilike '%' || query_value || '%'
        or (phone_query <> '' and regexp_replace(sales_order.customer_phone, '[^0-9]', '', 'g') like '%' || phone_query || '%')
        or exists (
          select 1
          from public.pos_sales_order_lines sales_line
          left join public.pos_repair_tickets repair_ticket on repair_ticket.id = sales_line.repair_ticket_id
          where sales_line.sales_order_id = sales_order.id
            and (
              sales_line.name ilike '%' || query_value || '%'
              or sales_line.sku ilike '%' || query_value || '%'
              or repair_ticket.ticket_code ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'source_ticket_id', '') ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'source_serial', '') ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'source_device', '') ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'source_description', '') ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'source_invoice_notes', '') ilike '%' || query_value || '%'
              or coalesce(sales_line.line_payload->>'note', '') ilike '%' || query_value || '%'
            )
        )
      )
    order by sales_order.invoice_number, (sales_order.store_id = 2 and sales_order.order_code like 'RD-PR-INV-%'), sales_order.created_at desc, sales_order.id desc
    ) grouped
    order by grouped.created_at desc, grouped.id desc
    limit safe_limit offset safe_offset
  ) sales_order;

  return jsonb_build_object(
    'ok', true,
    'store_code', selected_store.store_code,
    'orders', orders_payload,
    'date_from', date_from,
    'date_to', date_to
  );
end;
$function$;
create or replace function public.find_pos_invoice_by_number(session_token text,target_store_code text,target_invoice_number text)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare
  access_result jsonb := public.verify_staff_store_access(session_token,target_store_code);
  invoice_number_value text := trim(coalesce(target_invoice_number,''));
  matches jsonb;
begin
  if not coalesce((access_result->>'allowed')::boolean,false) then raise exception 'Store access denied'; end if;
  if invoice_number_value !~ '^[1-9][0-9]{0,18}$'
     or (length(invoice_number_value)=19 and invoice_number_value>'9223372036854775807') then
    return jsonb_build_object('order',null,'orders','[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(public.pos_sales_order_payload(invoice_order)
        order by invoice_order.created_at desc,invoice_order.id desc),'[]'::jsonb) into matches
  from (
    select distinct on (o.store_id=2 and o.order_code like 'RD-PR-INV-%') o.*
    from public.pos_sales_orders o join public.store_locations s on s.id=o.store_id
    where s.active and s.store_code=access_result->>'store_code' and o.invoice_number=invoice_number_value::bigint
    order by (o.store_id=2 and o.order_code like 'RD-PR-INV-%'),o.created_at desc,o.id desc
  ) invoice_order;
  return jsonb_build_object('order',matches->0,'orders',matches);
end
$function$;
