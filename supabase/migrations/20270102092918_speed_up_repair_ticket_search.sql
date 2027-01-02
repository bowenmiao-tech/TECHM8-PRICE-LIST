-- Repair ticket search: same rows, order and fields, far less work.
--
-- 1. The linked-invoice check starts from the few order lines that carry a
--    repair ticket instead of pattern-matching every sales order.
-- 2. Intake text uses a trigram index. Cards with more than 100 kB of intake
--    (old cards with embedded photos) match almost every trigram, so they are
--    kept out of it and checked directly, only for their own store. The store
--    is part of the index (as an array, which GIN supports without another
--    extension) so common words do not fetch every other store's cards.
-- 3. The activity helper becomes PL/pgSQL so its plan is cached. As a SQL
--    function it was planned again for every card returned.
--
-- Cards tied on position and both timestamps (bulk imports) had no defined order;
-- the id now breaks the tie, so repeated searches agree.
--
-- To avoid blocking ticket saves while the indexes build (about 6 seconds), run
-- both CREATE INDEX statements with CONCURRENTLY beforehand; the IF NOT EXISTS
-- below then does nothing.
set local lock_timeout = '2s';

do $guard$
begin
  -- The bodies below were copied from these exact live definitions.
  if (select count(*) from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and (p.proname, md5(p.prosrc)) in (
          ('pos_repair_ticket_activity', '69255a2fb614ebe3807688c0b4055822'),
          ('pos_repair_ticket_payload', '1fa7eecdf0160002acc281d170b9fe3b'),
          ('search_pos_repair_tickets', 'd74e68cbd5263dc74cfcc6bec4b491c3')
        )) <> 3 then
    raise exception 'Repair search functions have changed; review this migration';
  end if;
end
$guard$;

create index if not exists pos_repair_tickets_intake_trgm_idx
  on public.pos_repair_tickets using gin ((array[store_id]), (intake::text) extensions.gin_trgm_ops)
  where octet_length(intake::text) < 100000;

create index if not exists pos_repair_tickets_large_intake_idx
  on public.pos_repair_tickets (store_id)
  where octet_length(intake::text) >= 100000;

-- fold(value) LIKE fold(pattern) is what ILIKE does internally. ICU lowercasing
-- is slow, and for pure ASCII text the "C" collation gives the same result.
create or replace function public.pos_search_fold(value text)
returns text
language sql
immutable
parallel safe
as $function$
  select case
    when octet_length(value) = length(value) then lower(value collate "C")
    else lower(value)
  end
$function$;

revoke all on function public.pos_search_fold(text) from public, anon, authenticated;
grant execute on function public.pos_search_fold(text) to service_role;

create or replace function public.pos_repair_ticket_activity(ticket_row public.pos_repair_tickets)
returns jsonb
language plpgsql
stable
set search_path to ''
as $function$
begin
  return (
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
  select coalesce(jsonb_agg(event order by event->>'at' desc,event->>'id' desc),'[]'::jsonb) from events
  );
end;
$function$;

create or replace function public.search_pos_repair_tickets(
  session_token text,
  target_store_code text,
  search_query text default ''::text,
  result_limit integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  selected_store public.store_locations%rowtype;
  tickets_payload jsonb;
  query_value text := trim(coalesce(search_query, ''));
  phone_query text := regexp_replace(coalesce(search_query, ''), '[^0-9]', '', 'g');
  invoice_query text := regexp_replace(trim(coalesce(search_query, '')), '^#\s*', '');
  safe_limit integer := least(greatest(coalesce(result_limit, 200), 1), 500);
  like_pattern text;
  folded_pattern text;
  matched_ids bigint[];
  large_ids bigint[];
  ticket_ids bigint[];
begin
  if not public.is_valid_staff_session(session_token) then
    raise exception 'Invalid session';
  end if;

  select * into selected_store
  from public.store_locations store_location
  where store_location.active = true
    and store_location.store_code = coalesce(trim(target_store_code), '')
    and store_location.store_code <> 'warehouse';

  if not found then
    raise exception 'Store not found';
  end if;

  if query_value = '' then
    ticket_ids := array(
      select repair_ticket.id
      from public.pos_repair_tickets repair_ticket
      where repair_ticket.store_id = selected_store.id
        and repair_ticket.active = true
        and repair_ticket.closed_at is null
      order by repair_ticket.board_position, repair_ticket.status_updated_at desc, repair_ticket.created_at desc, repair_ticket.id
      limit safe_limit
    );
  else
    like_pattern := '%' || query_value || '%';
    folded_pattern := public.pos_search_fold(like_pattern);

    matched_ids := array(
      select sales_line.repair_ticket_id
      from public.pos_sales_order_lines sales_line
      join public.pos_sales_orders sales_order on sales_order.id = sales_line.sales_order_id
      where sales_line.repair_ticket_id is not null
        and (
          (invoice_query ~ '^[0-9]+$' and sales_order.invoice_number::text = invoice_query)
          or sales_order.order_code ilike like_pattern
        )
    );

    matched_ids := array(
      select repair_ticket.id
      from public.pos_repair_tickets repair_ticket
      where repair_ticket.store_id = selected_store.id
        and (
          repair_ticket.id in (select unnest(matched_ids))
          or public.pos_search_fold(repair_ticket.ticket_code) like folded_pattern
          or public.pos_search_fold(repair_ticket.display_label) like folded_pattern
          or public.pos_search_fold(repair_ticket.customer_name) like folded_pattern
          or public.pos_search_fold(repair_ticket.customer_phone) like folded_pattern
          or (phone_query <> '' and regexp_replace(repair_ticket.customer_phone, '[^0-9]', '', 'g') like '%' || phone_query || '%')
          or public.pos_search_fold(repair_ticket.title) like folded_pattern
          or public.pos_search_fold(repair_ticket.issue) like folded_pattern
        )
    );

    -- Intake text is the expensive part, so it comes last. The trigram index
    -- needs a run of three letters or digits; EXECUTE plans for this pattern.
    if query_value ~ '[[:alnum:]]{3}' then
      large_ids := array(
        select repair_ticket.id
        from public.pos_repair_tickets repair_ticket
        where repair_ticket.store_id = selected_store.id
          and octet_length(repair_ticket.intake::text) >= 100000
      );

      execute $sql$
        select $3 || array(
          select repair_ticket.id
          from public.pos_repair_tickets repair_ticket
          where repair_ticket.store_id = $1
            and array[repair_ticket.store_id] @> array[$1]
            and repair_ticket.id <> all($4)
            and octet_length(repair_ticket.intake::text) < 100000
            and repair_ticket.intake::text ilike $2
        )
      $sql$ into matched_ids using selected_store.id, like_pattern, matched_ids, large_ids;
    end if;

    -- Cards the index does not cover, skipping those already matched.
    matched_ids := matched_ids || array(
      select repair_ticket.id
      from public.pos_repair_tickets repair_ticket
      cross join lateral (select repair_ticket.intake::text as body offset 0) intake_text
      where repair_ticket.store_id = selected_store.id
        and (large_ids is null or repair_ticket.id = any(large_ids))
        and repair_ticket.id not in (select unnest(matched_ids))
        and public.pos_search_fold(intake_text.body) like folded_pattern
    );

    ticket_ids := array(
      select repair_ticket.id
      from public.pos_repair_tickets repair_ticket
      where repair_ticket.store_id = selected_store.id
        and repair_ticket.id in (select unnest(matched_ids))
      order by repair_ticket.board_position, repair_ticket.status_updated_at desc, repair_ticket.created_at desc, repair_ticket.id
      limit safe_limit
    );
  end if;

  -- Build cards only for the rows being returned, in the order picked above.
  select coalesce(
    jsonb_agg(public.pos_repair_ticket_payload(ticket) order by picked.position),
    '[]'::jsonb
  )
  into tickets_payload
  from unnest(ticket_ids) with ordinality as picked(id, position)
  join public.pos_repair_tickets ticket on ticket.id = picked.id;

  return jsonb_build_object(
    'ok', true,
    'store_code', selected_store.store_code,
    'store_name', selected_store.store_name,
    'tickets', tickets_payload
  );
end;
$function$;
