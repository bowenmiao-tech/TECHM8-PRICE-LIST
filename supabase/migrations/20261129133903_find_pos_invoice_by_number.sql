create function public.find_pos_invoice_by_number(
  session_token text,
  target_store_code text,
  target_invoice_number text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  access_result jsonb := public.verify_staff_store_access(session_token, target_store_code);
  invoice_number_value text := trim(coalesce(target_invoice_number, ''));
  invoice_order public.pos_sales_orders%rowtype;
begin
  if not coalesce((access_result->>'allowed')::boolean, false) then
    raise exception 'Store access denied';
  end if;

  if invoice_number_value !~ '^[1-9][0-9]{0,18}$'
     or (length(invoice_number_value) = 19 and invoice_number_value > '9223372036854775807') then
    return jsonb_build_object('order', null);
  end if;

  select sales_order.* into invoice_order
  from public.pos_sales_orders sales_order
  join public.store_locations store on store.id = sales_order.store_id
  where store.store_code = access_result->>'store_code'
    and store.active
    and sales_order.invoice_number = invoice_number_value::bigint
  order by sales_order.created_at desc, sales_order.id desc
  limit 1;

  return jsonb_build_object('order', case when found then public.pos_sales_order_payload(invoice_order) end);
end;
$$;

revoke all on function public.find_pos_invoice_by_number(text, text, text) from public, anon, authenticated;
grant execute on function public.find_pos_invoice_by_number(text, text, text) to anon, authenticated;
