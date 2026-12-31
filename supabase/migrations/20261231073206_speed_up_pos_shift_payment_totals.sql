-- Keep the historical payment fallback and use the two shift indexes independently.
set local lock_timeout = '2s';

create index if not exists pos_sales_orders_shift_store_idx
  on public.pos_sales_orders (shift_id, store_id) where shift_id is not null;

CREATE OR REPLACE FUNCTION public.get_pos_shift_payment_totals_before_store_credit(session_token text, target_shift_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  shift_row public.pos_store_shifts%rowtype;
  totals_payload jsonb;
  gross_received numeric;
begin
  if not public.is_valid_staff_session(session_token) then raise exception 'Invalid session'; end if;

  select * into shift_row
  from public.pos_store_shifts shift_record
  where shift_record.shift_code = coalesce(trim(target_shift_code), '')
  limit 1;
  if not found then raise exception 'Shift not found'; end if;

  with shift_payments as materialized (
    -- A payment can settle an older invoice. Use the order's shift only
    -- when the payment has no shift of its own, never for both branches.
    select payment.method, payment.amount
    from public.pos_sales_order_payments payment
    join public.pos_sales_orders sales_order on sales_order.id = payment.sales_order_id
    where payment.shift_id = shift_row.shift_code
      and sales_order.store_id = shift_row.store_id
    union all
    select payment.method, payment.amount
    from public.pos_sales_orders sales_order
    join public.pos_sales_order_payments payment on payment.sales_order_id = sales_order.id
    where sales_order.store_id = shift_row.store_id
      and sales_order.shift_id = shift_row.shift_code
      and payment.shift_id is null
  ), received as (
    select method, round(sum(amount), 2) as amount
    from shift_payments
    group by method
  ),
  refunded as (
    select refund.method, round(sum(refund.amount), 2) as amount
    from public.pos_sales_refunds refund
    where refund.store_id = shift_row.store_id
      and refund.shift_id = shift_row.shift_code
    group by refund.method
  ),
  paid_out as (
    select acquisition.payout_method as method, round(sum(acquisition.payout_amount), 2) as amount
    from public.pos_used_device_acquisitions acquisition
    where acquisition.store_id = shift_row.store_id
      and acquisition.shift_id = shift_row.shift_code
    group by acquisition.payout_method
  ),
  methods as (
    select method from received
    union select method from refunded
    union select method from paid_out
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'method', methods.method,
    'received', coalesce(received.amount, 0),
    'refunded', coalesce(refunded.amount, 0),
    'paid_out', coalesce(paid_out.amount, 0),
    'amount', coalesce(received.amount, 0) - coalesce(refunded.amount, 0) - coalesce(paid_out.amount, 0)
  ) order by methods.method), '[]'::jsonb),
    (select coalesce(round(sum(amount), 2), 0) from shift_payments)
  into totals_payload, gross_received
  from methods
  left join received on received.method = methods.method
  left join refunded on refunded.method = methods.method
  left join paid_out on paid_out.method = methods.method;

  return jsonb_build_object(
    'ok', true,
    'shift_id', shift_row.shift_code,
    'payment_totals', totals_payload,
    'order_count', (
      select count(*) from public.pos_sales_orders sales_order
      where sales_order.store_id = shift_row.store_id and sales_order.shift_id = shift_row.shift_code
    ),
    'gross_sales', gross_received,
    'deposit_balance_outstanding', (
      select coalesce(round(sum(sales_order.total - sales_order.amount_paid), 2), 0)
      from public.pos_sales_orders sales_order
      where sales_order.store_id = shift_row.store_id
        and sales_order.shift_id = shift_row.shift_code
        and sales_order.payment_status = 'deposit'
    ),
    'used_device_acquisition_count', (
      select count(*) from public.pos_used_device_acquisitions acquisition
      where acquisition.store_id = shift_row.store_id and acquisition.shift_id = shift_row.shift_code
    ),
    'used_device_acquisition_spend', (
      select coalesce(sum(acquisition.payout_amount), 0)
      from public.pos_used_device_acquisitions acquisition
      where acquisition.store_id = shift_row.store_id and acquisition.shift_id = shift_row.shift_code
    )
  );
end;
$function$
;
