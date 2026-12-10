-- Product inventory is sparse. An absent store balance is zero until the
-- first stocktake, transfer, or sale writes a balance for that SKU.
insert into public.stores (slug, name, suburb, state, is_active, is_test)
values ('booval', 'Booval', 'Booval', 'QLD', true, false)
on conflict (slug) do nothing;

-- Use matching lists for presenting and validating transfer destinations.
do $migration$
declare
  patch record;
  definition text;
  existing_count integer;
begin
  for patch in
    select * from (values
      ('public.list_pos_transfer_stores()'::regprocedure,
        $p$array\['park-ridge', 'north-lakes', 'fairfield', 'toowong'\]$p$,
        $r$array['park-ridge', 'north-lakes', 'fairfield', 'toowong', 'brassall', 'booval']$r$),
      ('public.create_pos_stock_transfer(text,text,jsonb,text,text,uuid)'::regprocedure,
        $p$array\['park-ridge', 'fairfield', 'north-lakes', 'toowong'\]$p$,
        $r$array['park-ridge', 'fairfield', 'north-lakes', 'toowong', 'brassall', 'booval']$r$)
    ) as patches(routine, pattern, replacement)
  loop
    definition := pg_get_functiondef(patch.routine);
    select count(*) into existing_count from regexp_matches(definition, patch.pattern, 'g');
    if existing_count <> 2 then
      raise exception 'Unexpected transfer store list for %: found %', patch.routine, existing_count;
    end if;
    execute regexp_replace(definition, patch.pattern, patch.replacement, 'g');
  end loop;
end;
$migration$;
