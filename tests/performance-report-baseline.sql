-- Read-only baseline fixtures; installed only in pg_temp inside the rollback test.
CREATE OR REPLACE FUNCTION pg_temp.performance_report_baseline(session_token text, target_store_code text, date_from date DEFAULT NULL::date, date_to date DEFAULT NULL::date, order_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor jsonb;
  selected_store public.store_locations%rowtype;
  from_value date := coalesce(date_from, (now() at time zone 'Australia/Brisbane')::date);
  to_value date := coalesce(date_to, date_from, (now() at time zone 'Australia/Brisbane')::date);
  limit_value integer := least(greatest(coalesce(order_limit, 300), 1), 1000);
  report jsonb;
begin
  actor := public.pos_authorized_actor(session_token, target_store_code, null);
  if from_value > to_value then raise exception 'Start date must not be after end date'; end if;
  if to_value - from_value > 366 then raise exception 'Report range cannot exceed 367 days'; end if;

  select * into selected_store
  from public.store_locations
  where id = nullif(actor->>'store_id', '')::bigint;
  if not found then raise exception 'Store not found'; end if;

  with takings_movements as materialized (
    select * from public.pos_takings_line_movements(array[selected_store.id],from_value,to_value)
  ), payment_rows as materialized (
    select
      payment.sales_order_id,
      payment.method,
      payment.amount,
      coalesce(payment.business_date, (payment.created_at at time zone 'Australia/Brisbane')::date) as paid_on,
      coalesce(nullif(trim(payment.staff_name), ''), nullif(trim(sales_order.staff_name), ''), 'Unknown') as collector_name
    from public.pos_sales_order_payments payment
    join public.pos_sales_orders sales_order on sales_order.id = payment.sales_order_id
    where sales_order.store_id = selected_store.id
      and coalesce(payment.business_date, (payment.created_at at time zone 'Australia/Brisbane')::date)
          between from_value and to_value
  ),
  refund_rows as materialized (
    select
      refund.id,
      refund.sales_order_id,
      refund.method,
      refund.amount,
      coalesce(nullif(trim(refund.staff_name), ''), 'Unknown') as refund_staff_name
    from public.pos_sales_refunds refund
    where refund.store_id = selected_store.id
      and coalesce(refund.business_date, (refund.created_at at time zone 'Australia/Brisbane')::date)
          between from_value and to_value
  ),
  paid_orders as (
    select
      sales_order_id,
      min(paid_on) as paid_on,
      sum(amount) as order_received,
      string_agg(distinct collector_name, ', ' order by collector_name) as collector_names
    from payment_rows
    where lower(trim(method)) <> 'store credit'
    group by 1
  ),
  order_received as (
    select sales_order_id,line_type,sum(amount) as received
    from takings_movements where event_type='sale' group by 1,2
  ),
  order_refunded as (
    select sales_order_id,line_type,-sum(amount) as refunded,
      sum(quantity)::integer as returned_units,
      string_agg(distinct staff_name, ', ' order by staff_name) as refund_staff_names
    from takings_movements where event_type='refund' group by 1,2
  ),
  order_units as (
    select sales_order_id, case when line_type in ('product','retail') then 'retail' when line_type in ('repair','used_device') then line_type else 'other' end as line_type, sum(quantity)::integer as gross_units
    from public.pos_sales_order_lines
    where sales_order_id in (select sales_order_id from paid_orders)
       or sales_order_id in (select sales_order_id from order_refunded)
    group by 1, 2
  ),
  order_rows as (
    select
      coalesce(received_side.sales_order_id, refunded_side.sales_order_id) as sales_order_id,
      coalesce(received_side.line_type, refunded_side.line_type) as line_type,
      coalesce(received_side.received, 0) as received,
      coalesce(refunded_side.refunded, 0) as refunded,
      coalesce(order_units.gross_units, 0) as gross_units,
      coalesce(refunded_side.returned_units, 0) as returned_units,
      coalesce(order_units.gross_units, 0) - coalesce(refunded_side.returned_units, 0) as units,
      paid_orders.paid_on,
      paid_orders.collector_names,
      refunded_side.refund_staff_names
    from order_received received_side
    full outer join order_refunded refunded_side
      on refunded_side.sales_order_id = received_side.sales_order_id
     and refunded_side.line_type = received_side.line_type
    left join order_units
      on order_units.sales_order_id = coalesce(received_side.sales_order_id, refunded_side.sales_order_id)
     and order_units.line_type = coalesce(received_side.line_type, refunded_side.line_type)
    left join paid_orders
      on paid_orders.sales_order_id = coalesce(received_side.sales_order_id, refunded_side.sales_order_id)
  ),
  category_rows as (
    select
      line_type,
      round(sum(received), 2) as received,
      round(sum(refunded), 2) as refunded,
      sum(gross_units)::integer as gross_units,
      sum(returned_units)::integer as returned_units,
      sum(units)::integer as units,
      count(*)::integer as order_count
    from order_rows
    group by 1
  ),
  ranked_orders as (
    select
      order_rows.*,
      row_number() over (partition by order_rows.line_type order by order_rows.received - order_rows.refunded desc) as rank
    from order_rows
  ),
  -- Daily takings for the trend chart: a fixed 30-day window ending on the
  -- report end date, aggregated once per day rather than per row.
  trend_payments as (
    select coalesce(payment.business_date, (payment.created_at at time zone 'Australia/Brisbane')::date) as day,
           sum(payment.amount) as received
    from public.pos_sales_order_payments payment
    join public.pos_sales_orders sales_order on sales_order.id = payment.sales_order_id
    where sales_order.store_id = selected_store.id
      and lower(trim(payment.method)) <> 'store credit'
      and coalesce(payment.business_date, (payment.created_at at time zone 'Australia/Brisbane')::date)
          between to_value - 29 and to_value
    group by 1
  ),
  trend_refunds as (
    select coalesce(refund.business_date, (refund.created_at at time zone 'Australia/Brisbane')::date) as day,
           sum(refund.amount) as refunded
    from public.pos_sales_refunds refund
    where refund.store_id = selected_store.id
      and lower(trim(refund.method)) <> 'store credit'
      and coalesce(refund.business_date, (refund.created_at at time zone 'Australia/Brisbane')::date)
          between to_value - 29 and to_value
    group by 1
  ),
  daily_trend_rows as (
    select
      day_series::date as day,
      coalesce(trend_payments.received, 0) as received,
      coalesce(trend_refunds.refunded, 0) as refunded
    from generate_series(to_value - 29, to_value, interval '1 day') as day_series
    left join trend_payments on trend_payments.day = day_series::date
    left join trend_refunds on trend_refunds.day = day_series::date
  ),
  hourly_payments as (
    select extract(hour from coalesce(payment.taken_at, payment.created_at) at time zone 'Australia/Brisbane')::int as hour,
           sum(payment.amount) as received,
           count(distinct payment.sales_order_id) as order_count
    from public.pos_sales_order_payments payment
    join public.pos_sales_orders sales_order on sales_order.id = payment.sales_order_id
    where sales_order.store_id = selected_store.id
      and lower(trim(payment.method)) <> 'store credit'
      and from_value = to_value
      and coalesce(payment.business_date, (payment.created_at at time zone 'Australia/Brisbane')::date) = from_value
    group by 1
  ),
  hourly_refunds as (
    select extract(hour from refund.created_at at time zone 'Australia/Brisbane')::int as hour,
           sum(refund.amount) as refunded
    from public.pos_sales_refunds refund
    where refund.store_id = selected_store.id
      and lower(trim(refund.method)) <> 'store credit'
      and from_value = to_value
      and coalesce(refund.business_date, (refund.created_at at time zone 'Australia/Brisbane')::date) = from_value
    group by 1
  ),
  hourly_bounds as (
    select min(hour) as first_hour, max(hour) as last_hour
    from (
      select hour from hourly_payments
      union all
      select hour from hourly_refunds
    ) active_hours
  ),
  hourly_rows as (
    select
      hour_series as hour,
      coalesce(hourly_payments.received, 0) as received,
      coalesce(hourly_refunds.refunded, 0) as refunded,
      coalesce(hourly_payments.order_count, 0) as order_count
    from hourly_bounds
    cross join generate_series(
      least(hourly_bounds.first_hour, 9),
      greatest(hourly_bounds.last_hour, 17)
    ) as hour_series
    left join hourly_payments on hourly_payments.hour = hour_series
    left join hourly_refunds on hourly_refunds.hour = hour_series
    where hourly_bounds.first_hour is not null
  ),
  payment_methods as (
    select
      method_keys.method,
      coalesce(paid.received, 0) as received,
      coalesce(given_back.refunded, 0) as refunded
    from (
      select method from payment_rows
      union
      select method from refund_rows
    ) method_keys
    left join (select method, round(sum(amount), 2) as received from payment_rows group by 1) paid
      on paid.method = method_keys.method
    left join (select method, round(sum(amount), 2) as refunded from refund_rows group by 1) given_back
      on given_back.method = method_keys.method
  ),
  shift_rows as materialized (
    select
      shift_record.status,
      shift_record.closed_by,
      case
        when shift_record.differences ? 'cash'
          then nullif(shift_record.differences->>'cash', '')::numeric
        else null
      end as cash_difference
    from public.pos_store_shifts shift_record
    where shift_record.store_id = selected_store.id
      and shift_record.business_date between from_value and to_value
  ),
  shift_summary as (
    select
      count(*) filter (where status = 'open')::integer as open_shift_count,
      count(*) filter (where status = 'closed')::integer as closed_shift_count,
      count(cash_difference) > 0 as cash_difference_recorded,
      coalesce(round(sum(cash_difference), 2), 0) as cash_difference,
      string_agg(distinct trim(closed_by), ', ' order by trim(closed_by)) filter (
        where nullif(trim(closed_by), '') is not null
          and lower(trim(closed_by)) <> 'system daily reset'
      ) as handover_staff
    from shift_rows
  )
  select jsonb_build_object(
    'ok', true,
    'accounting_basis', 'payments',
    'store_code', selected_store.store_code,
    'store_name', selected_store.store_name,
    'date_from', from_value,
    'date_to', to_value,
    'hourly_trend', coalesce((
      select jsonb_agg(jsonb_build_object(
        'hour', hour,
        'received', round(received, 2),
        'refunded', round(refunded, 2),
        'net', round(received - refunded, 2),
        'order_count', order_count
      ) order by hour)
      from hourly_rows
    ), '[]'::jsonb),
    'daily_trend', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', day,
        'received', round(received, 2),
        'refunded', round(refunded, 2),
        'net', round(received - refunded, 2)
      ) order by day)
      from daily_trend_rows
    ), '[]'::jsonb),
    'totals', jsonb_build_object(
      'received', coalesce((select round(sum(amount), 2) from payment_rows where lower(trim(method)) <> 'store credit'), 0),
      'refunded', coalesce((select round(sum(amount), 2) from refund_rows where lower(trim(method)) <> 'store credit'), 0),
      'net', coalesce((select round(sum(amount), 2) from payment_rows where lower(trim(method)) <> 'store credit'), 0)
             - coalesce((select round(sum(amount), 2) from refund_rows where lower(trim(method)) <> 'store credit'), 0),
      'order_count', (select count(*)::integer from paid_orders),
      'refund_count', (select count(*)::integer from refund_rows where lower(trim(method)) <> 'store credit'),
      'returned_units', coalesce((select sum(returned_units)::integer from order_refunded), 0),
      'unallocated', coalesce((select round(sum(amount), 2) from payment_rows where lower(trim(method)) <> 'store credit'), 0)
                     - coalesce((select round(sum(received), 2) from order_received), 0)
    ),
    'shift_summary', (select jsonb_build_object(
      'open_shift_count', open_shift_count,
      'closed_shift_count', closed_shift_count,
      'cash_difference_recorded', cash_difference_recorded,
      'cash_difference', cash_difference,
      'handover_staff', handover_staff
    ) from shift_summary),
    'payment_totals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'method', method, 'received', received, 'refunded', refunded, 'net', received - refunded
      ) order by received - refunded desc)
      from payment_methods
    ), '[]'::jsonb),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'type', category_rows.line_type,
        'gross_units', category_rows.gross_units,
        'returned_units', category_rows.returned_units,
        'units', category_rows.units,
        'order_count', category_rows.order_count,
        'received', category_rows.received,
        'refunded', category_rows.refunded,
        'net', category_rows.received - category_rows.refunded,
        'truncated', category_rows.order_count > limit_value,
        'orders', coalesce((
          select jsonb_agg(jsonb_build_object(
            'order_code', sales_order.order_code,
            'invoice_number', sales_order.invoice_number,
            'paid_on', ranked_orders.paid_on,
            'business_date', sales_order.business_date,
            'created_at', sales_order.created_at,
            'customer_name', sales_order.customer_name,
            'staff_name', ranked_orders.collector_names,
            'refund_staff_name', ranked_orders.refund_staff_names,
            'gross_units', ranked_orders.gross_units,
            'returned_units', ranked_orders.returned_units,
            'units', ranked_orders.units,
            'received', ranked_orders.received,
            'refunded', ranked_orders.refunded,
            'net', ranked_orders.received - ranked_orders.refunded
          ) order by ranked_orders.received - ranked_orders.refunded desc)
          from ranked_orders
          join public.pos_sales_orders sales_order on sales_order.id = ranked_orders.sales_order_id
          where ranked_orders.line_type = category_rows.line_type
            and ranked_orders.rank <= limit_value
        ), '[]'::jsonb)
      ) order by category_rows.received - category_rows.refunded desc)
      from category_rows
    ), '[]'::jsonb)
  ) into report;

  return report;
end;
$function$;

CREATE OR REPLACE FUNCTION pg_temp.performance_report_enriched_baseline(session_token text, target_store_code text, date_from date DEFAULT NULL::date, date_to date DEFAULT NULL::date, order_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result_payload jsonb;
  credit_issued numeric(12,2);
  credit_redeemed numeric(12,2);
  totals jsonb;
  enriched_categories jsonb;
begin
  result_payload := pg_temp.performance_report_baseline(
    session_token, target_store_code, date_from, date_to, order_limit
  );
  select
    coalesce(sum((entry->>'received')::numeric), 0),
    coalesce(sum((entry->>'refunded')::numeric), 0)
  into credit_redeemed, credit_issued
  from jsonb_array_elements(result_payload->'payment_totals') entry
  where lower(trim(entry->>'method')) = 'store credit';
  totals := result_payload->'totals';
  totals := totals || jsonb_build_object(
    'store_credit_issued', credit_issued,
    'store_credit_redeemed', credit_redeemed
  );

  with shown_orders as (
    select distinct category.value->>'type' as category_type,
      order_row.value->>'order_code' as order_code
    from jsonb_array_elements(coalesce(result_payload->'categories', '[]'::jsonb)) category(value)
    cross join lateral jsonb_array_elements(coalesce(category.value->'orders', '[]'::jsonb)) order_row(value)
  ), descriptions as (
    select shown.category_type, shown.order_code,
      jsonb_agg(jsonb_build_object(
        'name', sales_line.name,
        'device', case when sales_line.line_type = 'repair' then
          coalesce(nullif(trim(repair_ticket.title), ''),
            nullif(nullif(trim(sales_line.line_payload->>'source_device'), ''), '-'))
          else null end,
        'qty', sales_line.quantity
      ) order by sales_line.line_number) as items
    from shown_orders shown
    join public.pos_sales_orders sales_order on sales_order.order_code = shown.order_code
    join public.store_locations store on store.id = sales_order.store_id
      and lower(store.store_code) = lower(trim(target_store_code))
    join public.pos_sales_order_lines sales_line on sales_line.sales_order_id = sales_order.id
    left join public.pos_repair_tickets repair_ticket on repair_ticket.id = sales_line.repair_ticket_id
    where (case
      when sales_line.line_type in ('product', 'retail') then 'retail'
      when sales_line.line_type in ('repair', 'used_device') then sales_line.line_type
      else 'other'
    end) = shown.category_type
    group by shown.category_type, shown.order_code
  )
  select coalesce(jsonb_agg(category.value || jsonb_build_object(
    'orders', coalesce((
      select jsonb_agg(order_row.value || jsonb_build_object(
        'items', coalesce(description.items, '[]'::jsonb)
      ) order by order_row.ordinality)
      from jsonb_array_elements(coalesce(category.value->'orders', '[]'::jsonb))
        with ordinality order_row(value, ordinality)
      left join descriptions description
        on description.category_type = category.value->>'type'
       and description.order_code = order_row.value->>'order_code'
    ), '[]'::jsonb)
  ) order by category.ordinality), '[]'::jsonb)
  into enriched_categories
  from jsonb_array_elements(coalesce(result_payload->'categories', '[]'::jsonb))
    with ordinality category(value, ordinality);

  return result_payload || jsonb_build_object(
    'totals', totals,
    'categories', enriched_categories
  );
end;
$function$;

