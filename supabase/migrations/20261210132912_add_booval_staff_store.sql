insert into public.store_locations (store_code, store_name, sort_order, active, is_test)
values ('booval', 'Booval', 7, true, false)
on conflict (store_code) do nothing;

-- Create the same repair-parts catalogue with no opening balance.
insert into public.lcd_inventory_items
  (store_id, model_name, variant_name, category_key, current_qty, active)
select booval.id, part.model_name, part.variant_name, part.category_key, 0, true
from public.store_locations booval
cross join (
  select distinct on (part.model_name, part.variant_name)
    part.model_name, part.variant_name, part.category_key
  from public.lcd_inventory_items part
  join public.store_locations source on source.id = part.store_id
  where source.active and not source.is_test and source.store_code <> 'booval' and part.active
  order by part.model_name, part.variant_name, source.sort_order, source.id
) part
where booval.store_code = 'booval'
on conflict (store_id, model_name, variant_name) do nothing;

-- Keep deployed report calculations and permissions while extending the store lists.
do $migration$
declare
  patch record;
  definition text;
  existing_count integer;
  pattern constant text := $p$array\['parkridge',\s*'fairfield',\s*'northlakes',\s*'toowong'(,\s*'brassall')?\]$p$;
begin
  for patch in
    select * from (values
      ('public.get_admin_sales_overview(text,date,date)'::regprocedure, 2),
      ('public.get_admin_sales_overview_before_store_credit(text,date,date)'::regprocedure, 2),
      ('public.get_admin_sales_drilldown(text,date,date,text,text,text,integer,integer)'::regprocedure, 2),
      ('public.get_admin_sales_by_item(text,date,date,text,text,text,text,integer,integer)'::regprocedure, 2),
      ('public.get_admin_store_sales_targets(text,date)'::regprocedure, 1)
    ) as patches(routine, expected_count)
  loop
    definition := pg_get_functiondef(patch.routine);
    select count(*) into existing_count from regexp_matches(definition, pattern, 'g');
    if existing_count <> patch.expected_count then
      raise exception 'Unexpected store list for %: found %', patch.routine, existing_count;
    end if;
    execute regexp_replace(definition, pattern,
      $r$array['parkridge','fairfield','northlakes','toowong','brassall','booval']$r$, 'g');
  end loop;

  definition := pg_get_functiondef('public.get_staff_transfer_context(text,text,text,text)'::regprocedure);
  if strpos(definition, $r$when 'brassall' then 'brassall'$r$) = 0 then
    raise exception 'Unexpected store mapping for get_staff_transfer_context';
  end if;
  execute replace(definition, $r$when 'brassall' then 'brassall'$r$,
    $r$when 'brassall' then 'brassall'
    when 'booval' then 'booval'$r$);
end;
$migration$;
