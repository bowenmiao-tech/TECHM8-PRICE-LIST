-- Repair ticket search must return the same cards as before it was sped up.
-- Run after migration 20270102092918. Creates temporary functions only and
-- always rolls back.
begin;
set local statement_timeout = '90s';

-- Reference: the search and activity definitions from before the migration.
-- The reference search returns ticket codes; card fields are compared below.
create function pg_temp.reference_search(target_store_code text, search_query text, result_limit integer)
returns jsonb language plpgsql set search_path to '' as $reference$
declare
  selected_store public.store_locations%rowtype;
  tickets_payload jsonb;
  query_value text := trim(coalesce(search_query, ''));
  phone_query text := regexp_replace(coalesce(search_query, ''), '[^0-9]', '', 'g');
  invoice_query text := regexp_replace(trim(coalesce(search_query, '')), '^#\s*', '');
  safe_limit integer := least(greatest(coalesce(result_limit, 200), 1), 500);
begin
  select * into selected_store
  from public.store_locations store_location
  where store_location.active = true
    and store_location.store_code = coalesce(trim(target_store_code), '')
    and store_location.store_code <> 'warehouse';

  if not found then
    raise exception 'Store not found';
  end if;

  select coalesce(
    jsonb_agg(ticket.ticket_code order by ticket.board_position, ticket.status_updated_at desc, ticket.created_at desc),
    '[]'::jsonb
  )
  into tickets_payload
  from (
    select repair_ticket.*
    from public.pos_repair_tickets repair_ticket
    where repair_ticket.store_id = selected_store.id
      and (query_value <> '' or (repair_ticket.active = true and repair_ticket.closed_at is null))
      and (
        query_value = ''
        or repair_ticket.ticket_code ilike '%' || query_value || '%'
        or repair_ticket.display_label ilike '%' || query_value || '%'
        or repair_ticket.customer_name ilike '%' || query_value || '%'
        or repair_ticket.customer_phone ilike '%' || query_value || '%'
        or (phone_query <> '' and regexp_replace(repair_ticket.customer_phone, '[^0-9]', '', 'g') like '%' || phone_query || '%')
        or repair_ticket.title ilike '%' || query_value || '%'
        or repair_ticket.issue ilike '%' || query_value || '%'
        or repair_ticket.intake::text ilike '%' || query_value || '%'
        or exists (
          select 1
          from public.pos_sales_order_lines sales_line
          join public.pos_sales_orders sales_order on sales_order.id = sales_line.sales_order_id
          where sales_line.repair_ticket_id = repair_ticket.id
            and (
              (invoice_query ~ '^[0-9]+$' and sales_order.invoice_number::text = invoice_query)
              or sales_order.order_code ilike '%' || query_value || '%'
            )
        )
      )
    order by repair_ticket.board_position, repair_ticket.status_updated_at desc, repair_ticket.created_at desc
    limit safe_limit
  ) ticket;

  return jsonb_build_object(
    'ok', true,
    'store_code', selected_store.store_code,
    'store_name', selected_store.store_name,
    'tickets', tickets_payload
  );
end;
$reference$;

create function pg_temp.reference_activity(ticket_row public.pos_repair_tickets)
returns jsonb language sql stable set search_path to '' as $reference$
  with orders as (
    select distinct o.id,o.invoice_number from public.pos_sales_orders o
    join public.pos_sales_order_lines l on l.sales_order_id=o.id where l.repair_ticket_id=ticket_row.id
  ), events as (
    select e.value as event from jsonb_array_elements(coalesce(ticket_row.activity,'[]'::jsonb)) e
      where coalesce(e.value->>'source','') not in ('invoice','signature','derived')
    union all
    select jsonb_build_object('id','PAY-'||p.id,'type','paid','source','invoice',
      'staffName',coalesce(nullif(p.staff_name,''),'Unknown staff'),'at',coalesce(p.taken_at,p.created_at),
      'text','received $'||p.amount::text||' via '||p.method||' on invoice #'||o.invoice_number)
    from orders o join public.pos_sales_order_payments p on p.sales_order_id=o.id
    union all
    select jsonb_build_object('id','REFUND-'||r.id,'type','refund','source','invoice',
      'staffName',r.staff_name,'at',r.created_at,
      'text','refunded $'||r.amount::text||' via '||r.method||' on invoice #'||o.invoice_number||
        case when coalesce(r.reason,'')='' then '' else ' — '||r.reason end)
    from orders o join public.pos_sales_refunds r on r.sales_order_id=o.id
    union all
    select jsonb_build_object('id','SIGN-'||s.id,'type','signature','source','signature',
      'staffName',s.witnessed_by,'at',s.signed_at,'text','witnessed the customer signing repair terms '||s.terms_version)
    from public.pos_repair_card_signatures s where s.repair_ticket_id=ticket_row.id
    union all
    select jsonb_build_object('id','DELETE-'||ticket_row.id,'type','deleted','source','derived',
      'staffName',coalesce(nullif(ticket_row.updated_by,''),'Unknown staff'),'at',ticket_row.updated_at,
      'text','deleted this repair ticket; invoices and payments retained')
    where ticket_row.active=false and not exists(
      select 1 from jsonb_array_elements(coalesce(ticket_row.activity,'[]'::jsonb)) e where e->>'type'='deleted'
    )
  )
  select coalesce(jsonb_agg(event order by event->>'at' desc,event->>'id' desc),'[]'::jsonb) from events;
$reference$;

-- The installed search without its session check, so no staff session is made.
do $setup$
declare
  body text;
  session_check text := E'  if not public.is_valid_staff_session(session_token) then\n    raise exception ''Invalid session'';\n  end if;\n';
begin
  select prosrc into body from pg_proc
  where oid = 'public.search_pos_repair_tickets(text,text,text,integer)'::regprocedure;
  assert position(session_check in body) > 0, 'Search no longer checks the staff session';
  execute 'create function pg_temp.installed_search(session_token text, target_store_code text, search_query text, result_limit integer)'
    || ' returns jsonb language plpgsql set search_path to '''' as '
    || quote_literal(replace(body, session_check, ''));
end
$setup$;

do $test$
declare
  sample record;
  expected jsonb;
  actual jsonb;
  denied boolean := false;
  compared integer := 0;
begin
  for sample in
    with store as (
      select id, store_code from public.store_locations where active and store_code <> 'warehouse'
    ), ticket as (
      select distinct on (store_id) * from public.pos_repair_tickets
      where customer_name <> '' and length(customer_phone) >= 8 order by store_id, id desc
    ), invoice as (
      select distinct on (repair.store_id) repair.store_id, sales.invoice_number, sales.order_code
      from public.pos_sales_order_lines line
      join public.pos_sales_orders sales on sales.id = line.sales_order_id
      join public.pos_repair_tickets repair on repair.id = line.repair_ticket_id
      order by repair.store_id, sales.id desc
    )
    select store.id as store_id, store.store_code, query.kind, query.value, query.max_rows
    from store
    left join ticket on ticket.store_id = store.id
    left join invoice on invoice.store_id = store.id
    cross join lateral (values
      ('empty', '', 500), ('null', null, 500), ('small limit', '', 3), ('no match', 'zzqqxxjj', 500),
      ('name', upper(split_part(ticket.customer_name, ' ', 1)), 500),
      ('phone', ticket.customer_phone, 500),
      ('spaced phone', left(ticket.customer_phone, 4) || ' ' || substr(ticket.customer_phone, 5), 500),
      ('ticket code', lower(ticket.ticket_code), 500),
      ('invoice', invoice.invoice_number::text, 500), ('hash invoice', '# ' || invoice.invoice_number, 500),
      ('order code', lower(invoice.order_code), 500),
      ('intake text', 'passwordNoneReason', 500), ('two characters', 'zq', 500),
      ('wildcards', 'scr_en%repl', 500), ('non-ascii', 'é', 500), ('backslash', 'a\', 500)
    ) as query(kind, value, max_rows)
    -- Every shape on the busiest store; the main ones elsewhere, to stay light.
    where store.id = (select store_id from public.pos_repair_tickets group by store_id order by count(*) desc limit 1)
      or query.kind in ('empty', 'no match', 'name', 'invoice')
  loop
    expected := pg_temp.reference_search(sample.store_code, sample.value, sample.max_rows)->'tickets';
    actual := pg_temp.installed_search('', sample.store_code, sample.value, sample.max_rows)->'tickets';
    assert jsonb_array_length(actual) = jsonb_array_length(expected),
      format('%s / %s: row count changed', sample.store_code, sample.kind);
    -- Cards tied on all three sort columns never had a defined order, so compare
    -- the sort columns position by position. Without ties that is the exact order.
    assert not exists (
      select 1
      from jsonb_array_elements_text(expected) with ordinality old_row(code, position)
      join jsonb_array_elements(actual) with ordinality new_row(card, position) using (position)
      join public.pos_repair_tickets old_ticket on old_ticket.ticket_code = old_row.code
      join public.pos_repair_tickets new_ticket on new_ticket.ticket_code = new_row.card->>'id'
      where (old_ticket.board_position, old_ticket.status_updated_at, old_ticket.created_at)
        is distinct from (new_ticket.board_position, new_ticket.status_updated_at, new_ticket.created_at)
    ), format('%s / %s: order changed', sample.store_code, sample.kind);
    -- Same set, unless the limit cuts through a group of tied cards.
    assert jsonb_array_length(expected) = sample.max_rows or not exists (
      select code from jsonb_array_elements_text(expected) as old_row(code)
      except
      select card->>'id' from jsonb_array_elements(actual) as new_row(card)
    ), format('%s / %s: different cards', sample.store_code, sample.kind);
    -- Fields: every card is the shared payload, with the original activity.
    assert not exists (
      select 1
      from jsonb_array_elements(actual) as new_row(card)
      join public.pos_repair_tickets ticket on ticket.ticket_code = new_row.card->>'id'
      where new_row.card is distinct from public.pos_repair_ticket_payload(ticket)
         or new_row.card->'activity' is distinct from pg_temp.reference_activity(ticket)
    ), format('%s / %s: card fields changed', sample.store_code, sample.kind);
    compared := compared + 1;
  end loop;
  assert compared > 0, 'No stores to compare';

  begin
    perform public.search_pos_repair_tickets('bad-session', 'x', '', 10);
  exception when others then denied := sqlerrm = 'Invalid session'; end;
  assert denied, 'Invalid session accepted';
  assert not has_function_privilege('anon', 'public.search_pos_repair_tickets(text,text,text,integer)', 'execute'),
    'Anonymous callers can run the search directly';
end
$test$;

rollback;
