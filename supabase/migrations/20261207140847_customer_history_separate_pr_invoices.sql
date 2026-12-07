-- Keep customer history grouped the same way as invoice search: Park Ridge
-- RepairDesk imports (RD-PR-INV-*) that share an invoice number with a POS
-- invoice stay separate (see 20261207135929_separate_pr_invoices_by_origin).
create or replace function public.get_pos_customer_sales_history(
  session_token text,
  target_store_code text,
  customer_phone text default '',
  customer_name text default '',
  result_limit integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  access_result jsonb;
  selected_store public.store_locations%rowtype;
  orders_payload jsonb;
  wanted_phone text := public.pos_normalize_phone(customer_phone);
  wanted_name text := lower(trim(coalesce(customer_name, '')));
  safe_limit integer := least(greatest(coalesce(result_limit, 200), 1), 200);
begin
  access_result := public.verify_staff_store_access(session_token, target_store_code);
  if not coalesce((access_result->>'ok')::boolean, false)
    or not coalesce((access_result->>'allowed')::boolean, false) then
    raise exception '%', coalesce(access_result->>'message', 'Store access denied');
  end if;

  select * into selected_store
  from public.store_locations store_location
  where store_location.active = true
    and store_location.store_code = lower(trim(coalesce(target_store_code, '')))
    and store_location.store_code <> 'warehouse';
  if not found then raise exception 'Store not found'; end if;

  if wanted_phone = '' and wanted_name = '' then
    return jsonb_build_object('ok', true, 'store_code', selected_store.store_code, 'orders', '[]'::jsonb);
  end if;

  select coalesce(
    jsonb_agg(public.pos_sales_order_payload(sales_order) order by sales_order.created_at desc),
    '[]'::jsonb
  ) into orders_payload
  from (
    select grouped.* from (
      select distinct on (matched.invoice_number, (matched.store_id = 2 and matched.order_code like 'RD-PR-INV-%')) matched.*
      from (
        select sales_order.*
        from public.pos_sales_orders sales_order
        where wanted_phone <> ''
          and sales_order.store_id = selected_store.id
          and public.pos_normalize_phone(sales_order.customer_phone) = wanted_phone
        union
        select sales_order.*
        from public.pos_sales_orders sales_order
        where wanted_name <> ''
          and sales_order.store_id = selected_store.id
          and lower(trim(coalesce(sales_order.customer_name, ''))) = wanted_name
          and (wanted_phone = '' or public.pos_normalize_phone(sales_order.customer_phone) = '')
      ) matched
      order by matched.invoice_number, (matched.store_id = 2 and matched.order_code like 'RD-PR-INV-%'), matched.created_at desc, matched.id desc
    ) grouped
    order by grouped.created_at desc, grouped.id desc
    limit safe_limit
  ) sales_order;

  return jsonb_build_object(
    'ok', true,
    'store_code', selected_store.store_code,
    'orders', orders_payload
  );
end;
$$;
