-- Serialize the legacy daily report, rollover job and POS at the same store/date boundary.
create unique index if not exists one_daily_report_per_store_day
  on public.daily_report_submissions(store_id, report_date);

alter table public.pos_store_shifts add column if not exists close_submission_id uuid;
create schema if not exists pos_closing;
revoke all on schema pos_closing from public;
grant usage on schema pos_closing to anon, authenticated, service_role;

create or replace function pos_closing.run(session_token text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor jsonb;
  sh public.pos_store_shifts%rowtype;
  prior public.daily_report_submissions%rowtype;
  day_date date := (now() at time zone 'Australia/Brisbane')::date;
  store_code_value text := lower(trim(payload->>'store_code'));
  sid bigint;
  staff text;
  shift_totals jsonb;
  slip jsonb;
  repairs jsonb;
  sales jsonb;
  buys jsonb;
  source_version text;
  drawer jsonb := '{"cash":0,"card":0,"afterpay":0,"cnyPay":0,"bankTransfer":0}';
  actual jsonb := '{}';
  differences jsonb := '{}';
  report jsonb := payload->'report';
  entry jsonb;
  method text;
  expense numeric := 0;
  closing numeric := 0;
  value_amount numeric;
  banking numeric;
  payout numeric := 0;
  repair_amount numeric;
  device_amount numeric;
  net numeric;
  result jsonb;
  end_data jsonb;
  counts jsonb := payload->'cash_counts';
  submit_id uuid := nullif(payload->>'submission_id','')::uuid;
begin
  actor := public.pos_authorized_actor(session_token,store_code_value,payload->>'staff_name');
  sid := (actor->>'store_id')::bigint;
  staff := actor->>'staff_name';
  select * into strict sh from public.pos_store_shifts
    where shift_code=payload->>'shift_id' and store_id=sid for update;
  if sh.status='closed' and submit_id is not null and sh.closed_by=staff
     and sh.close_submission_id=submit_id then
    return jsonb_build_object('ok',true,'retry',true,'actual',sh.actual_totals,'system',sh.system_totals,
      'differences',sh.differences,'closing',sh.closing_cash_total,'opening',sh.opening_cash_total);
  end if;
  if sh.status<>'open' or sh.business_date<>day_date or sh.opening_confirmed_at is null then
    raise exception 'Check the open shift and opening cash for this store.';
  end if;
  select * into prior from public.daily_report_submissions
    where store_id=sid and report_date=day_date;
  shift_totals := public.get_pos_shift_payment_totals(session_token,sh.shift_code);
  for entry in select * from jsonb_array_elements(shift_totals->'payment_totals') loop
    method := case lower(trim(entry->>'method'))
      when 'cash' then 'cash' when 'afterpay' then 'afterpay' when 'after/zip' then 'afterpay'
      when 'cnypay' then 'cnyPay' when 'bank transfer' then 'bankTransfer'
      when 'online payment' then null when 'store credit' then null else 'card' end;
    if method is not null then
      drawer := jsonb_set(drawer,array[method],to_jsonb((drawer->>method)::numeric+(entry->>'amount')::numeric));
      if method='cash' then payout := payout+coalesce((entry->>'paid_out')::numeric,0); end if;
    end if;
  end loop;
  slip := public.get_pos_performance_report(session_token,store_code_value,day_date,day_date,1);
  slip := jsonb_build_object('store_name',actor->>'store_name','totals',slip->'totals',
    'payment_totals',slip->'payment_totals','shift_summary',slip->'shift_summary');
  repairs := public.daily_report_completed_repair_suggestions(sid,day_date);
  with paid as (
    select m.line_id, sum(m.amount) amount from public.pos_takings_line_movements(array[sid],day_date,day_date) m
    where m.event_type='sale' and m.line_type='used_device' and lower(trim(m.payment_method))<>'store credit'
    group by m.line_id having sum(m.amount)>0
  )
  select coalesce(jsonb_agg(jsonb_build_object('source_key',l.id,'invoice_number',o.invoice_number::text,
    'model_color_gb',l.name,'imei_no',coalesce(d.imei,d.serial_number,''),'new_or_used','Used',
    'staff_name',o.staff_name,'amount',paid.amount) order by l.id),'[]')
  into sales from paid join public.pos_sales_order_lines l on l.id=paid.line_id
    join public.pos_sales_orders o on o.id=l.sales_order_id and o.store_id=sid
    left join public.pos_used_devices d on d.id=l.used_device_id;
  select coalesce(jsonb_agg(jsonb_build_object('source_key',a.id,'reference',coalesce(a.buyback_number::text,a.acquisition_code),
    'model_color_gb_condition',parts.models,'imei',parts.serials,'staff_name',a.acquired_by,
    'payout_method',a.payout_method,'amount',a.payout_amount) order by a.id),'[]')
  into buys from public.pos_used_device_acquisitions a
    left join lateral (
      select string_agg(concat_ws(' ',d.brand,d.model,d.color,d.storage,d.intake_condition_grade),', ' order by d.id) models,
        string_agg(coalesce(d.imei,d.serial_number),', ' order by d.id) serials
      from public.pos_used_devices d where d.acquisition_id=a.id
    ) parts on true
    where a.store_id=sid and (a.acquired_at at time zone 'Australia/Brisbane')::date=day_date;
  source_version := md5(jsonb_build_array(sh.shift_code,sh.opening_cash_total,shift_totals,
    slip->'totals',repairs,sales,buys,prior.id)::text);
  if payload->>'action'='prepare' then
    return jsonb_build_object('ok',true,'date',day_date,'staff',staff,'store',actor->>'store_name',
      'opening',sh.opening_cash_total,'system',drawer,'slip',slip,'version',source_version,
      'repairs',repairs,'sales',sales,'buybacks',buys,'existing',prior.report_code,
      'staff_names',(select jsonb_agg(s.display_name order by s.display_name) from public.staff_directory s
        where s.active and (s.id=(actor->>'staff_id')::bigint or public.staff_has_store_access(s.id,sid))),
      'prior_expense',case when prior.id is not null and not exists(select from public.pos_store_shifts old
         where old.store_id=sid and old.business_date=day_date and old.status='closed')
       then (select coalesce(sum((x->>'amount')::numeric),0) from jsonb_array_elements(prior.cash_expense_lines_json) x
         where x->>'origin'='extra') else 0 end,
      'inventory',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'model',i.model_name,'variant',i.variant_name,
        'qty',i.current_qty) order by i.model_name,i.variant_name,i.id),'[]')
        from public.lcd_inventory_items i where i.store_id=sid and i.active),
      'draft',(select d.payload from public.daily_report_drafts d where d.store_id=sid and d.report_date=day_date
        and d.staff_id=(actor->>'staff_id')::bigint));
  end if;
  if payload->>'action' is distinct from 'submit' or submit_id is null or
     payload->>'version' is distinct from source_version then
    raise exception 'Sales or report changed. Exit and reopen Close shift to review the latest figures.';
  end if;
  if jsonb_typeof(counts) is distinct from 'object' or counts='{}'::jsonb then raise exception 'Count cash first'; end if;
  for method in select jsonb_object_keys(counts) loop
    if method not in ('100','50','20','10','5','2','1','0.5','0.2','0.1','0.05')
      or coalesce(counts->>method,'') !~ '^[0-9]{1,5}$' then raise exception 'Invalid cash count'; end if;
    closing := closing+method::numeric*(counts->>method)::integer;
  end loop;
  banking := closing-sh.opening_cash_total;
  if prior.id is null then
    if jsonb_typeof(report) is distinct from 'object' or coalesce(jsonb_array_length(report->'timesheet_lines'),0)=0 then
      raise exception 'Enter staff hours';
    end if;
    if exists(select from jsonb_array_elements(report->'lcd_lines') x group by (x->>'inventory_item_id')::bigint, x->>'action_type' having count(*)>1)
      or exists(select from jsonb_array_elements(report->'lcd_lines') x where nullif(x->>'inventory_item_id','') is null) then
      raise exception 'Check duplicate or missing parts';
    end if;
    if exists(select from jsonb_array_elements(report->'cash_expense_lines') x group by lower(trim(x->>'reference')) having count(*)>1) then
      raise exception 'Duplicate cash expense reference';
    end if;
    for entry in select * from jsonb_array_elements(report->'cash_expense_lines') loop
      if coalesce(trim(entry->>'reference'),'')='' or coalesce((entry->>'amount')::numeric,0)<=0
        or exists(select from jsonb_array_elements(buys) b where lower(b->>'reference')=lower(trim(entry->>'reference')))
        or exists(select from public.pos_sales_refunds r where r.store_id=sid and r.business_date=day_date
          and lower(r.refund_code)=lower(trim(entry->>'reference'))) then raise exception 'Check recorded cash payout or refund'; end if;
      expense := expense+round((entry->>'amount')::numeric,2);
    end loop;
    -- Staff attribution can be corrected. The payment, device and source identifiers are immutable.
    foreach method in array array['device_sales_lines','device_buyback_lines'] loop
      if jsonb_typeof(report->method) is distinct from 'array'
        or (select jsonb_agg(x-'staff_name' order by n) from jsonb_array_elements(report->method) with ordinality a(x,n))
        is distinct from (select jsonb_agg(x-'staff_name' order by n) from jsonb_array_elements(
          case when method='device_sales_lines' then sales else buys end) with ordinality a(x,n)) then
        raise exception 'Review the latest device records';
      end if;
    end loop;
    if jsonb_array_length(report->'repair_lines') is distinct from jsonb_array_length(repairs)
       or exists(select from jsonb_array_elements(report->'repair_lines') r where not exists(
         select from jsonb_array_elements(repairs) x where x->>'source_key'=r->>'source_key'
           and x->>'amount'=r->>'amount' and x->>'invoice_number'=r->>'invoice_number')) then
      raise exception 'Review the latest sales and repairs';
    end if;
  elsif not exists(select from public.pos_store_shifts old where old.store_id=sid and old.business_date=day_date
                     and old.status='closed') then
    select coalesce(sum((x->>'amount')::numeric),0) into expense
      from jsonb_array_elements(prior.cash_expense_lines_json) x where x->>'origin'='extra';
  end if;
  drawer := jsonb_set(drawer,'{cash}',to_jsonb((drawer->>'cash')::numeric-expense));
  for method in select jsonb_object_keys(drawer) loop
    value_amount := case when method='cash' then banking else round((payload->'actual'->>method)::numeric,2) end;
    if value_amount is null or abs(value_amount)>99999999 then raise exception 'Check actual amounts'; end if;
    actual := jsonb_set(actual,array[method],to_jsonb(value_amount));
    differences := jsonb_set(differences,array[method],to_jsonb(value_amount-(drawer->>method)::numeric));
  end loop;
  if prior.id is null then
    select coalesce(sum((x->>'amount')::numeric),0) into repair_amount from jsonb_array_elements(repairs) x;
    select coalesce(sum((x->>'amount')::numeric),0) into device_amount from jsonb_array_elements(sales) x;
    net := (slip->'totals'->>'net')::numeric;
    end_data := jsonb_build_object('cash_received',banking+expense+payout,'cash_to_be_banked',banking,
      'eftpos_sales',actual->'card','afterpay_sales',actual->'afterpay','cny_pay',actual->'cnyPay',
      'bank_transfer',actual->'bankTransfer','total_sales_input',net,'total_sales_breakdown',net,
      'expense_total',expense+payout,'repair_sales',repair_amount,'device_sales',device_amount,
      'accessories_sales',net-repair_amount-device_amount,'timesheet_lines',report->'timesheet_lines',
      'pending_parts',report->'pending_parts','system',drawer,'actual',actual,'differences',differences,'opening',sh.opening_cash_total,'closing',closing);
    result := public.submit_daily_report(session_token, (report-'timesheet_lines') || jsonb_build_object(
      'store_code',store_code_value,'staff_name',staff,'report_date',day_date,'end_of_day',end_data,
      'dismissed_repair_sources','[]'::jsonb,'customer_tracking',coalesce((select d.payload->'customer_tracking'
         from public.daily_report_drafts d where d.store_id=sid and d.report_date=day_date and d.staff_id=(actor->>'staff_id')::bigint),'{}')));
  end if;
  perform public.close_pos_store_shift_for_store(session_token,store_code_value,jsonb_build_object(
    'shift_id',sh.shift_code,'staff_name',staff,'system',drawer,'actual',actual,'differences',differences,
    'cash_counts',counts,'closing_cash_total',closing));
  update public.pos_store_shifts set close_submission_id=submit_id
    where id=sh.id;
  return jsonb_build_object('ok',true,'report_code',coalesce(prior.report_code,result->>'report_code'),
    'actual',actual,'system',drawer,'differences',differences,'closing',closing,'opening',sh.opening_cash_total);
end;
$$;
revoke all on function pos_closing.run(text,jsonb) from public;
grant execute on function pos_closing.run(text,jsonb) to anon,authenticated,service_role;
create or replace function public.pos_daily_close(session_token text,payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select pos_closing.run(session_token,payload);
$$;
revoke all on function public.pos_daily_close(text,jsonb) from public;
grant execute on function public.pos_daily_close(text,jsonb) to anon,authenticated,service_role;
notify pgrst,'reload schema';
