-- Customer purchase history used the general invoice search, which scans every
-- sales line (ilike over line_payload) and hit the 8s statement timeout.
-- This lookup matches only by normalised phone or exact name, using indexes.

create or replace function public.pos_normalize_phone(raw_phone text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when digits = '' then ''
    when digits like '61%' and length(digits) = 11 then '0' || substr(digits, 3)
    else digits
  end
  from (select regexp_replace(coalesce(raw_phone, ''), '[^0-9]', '', 'g') as digits) normalized;
$$;

create index if not exists pos_sales_orders_store_phone_idx
  on public.pos_sales_orders (store_id, public.pos_normalize_phone(customer_phone));

create index if not exists pos_sales_orders_store_customer_name_idx
  on public.pos_sales_orders (store_id, lower(trim(coalesce(customer_name, ''))));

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
      select distinct on (matched.invoice_number) matched.*
      from (
        select sales_order.*
        from public.pos_sales_orders sales_order
        where wanted_phone <> ''
          and sales_order.store_id = selected_store.id
          and public.pos_normalize_phone(sales_order.customer_phone) = wanted_phone
        union
        -- Orders saved without a phone fall back to the exact customer name.
        select sales_order.*
        from public.pos_sales_orders sales_order
        where wanted_name <> ''
          and sales_order.store_id = selected_store.id
          and lower(trim(coalesce(sales_order.customer_name, ''))) = wanted_name
          and (wanted_phone = '' or public.pos_normalize_phone(sales_order.customer_phone) = '')
      ) matched
      order by matched.invoice_number, matched.created_at desc, matched.id desc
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

revoke execute on function public.get_pos_customer_sales_history(text, text, text, text, integer)
  from public, authenticated;
grant execute on function public.get_pos_customer_sales_history(text, text, text, text, integer)
  to anon, service_role;
