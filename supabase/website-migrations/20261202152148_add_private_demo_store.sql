-- DEMO: private POS test store (product project).
--
-- The POS needs an active store row so DEMO can sell products and run
-- stocktakes, but DEMO must never be visible on the public website and its
-- test stock must never count toward a product's website stock total.
-- Product transfers already list only the four real stores, so DEMO is not
-- offered as a transfer source or destination.

alter table public.stores
  add column if not exists is_test boolean not null default false;

comment on column public.stores.is_test is
  'Private POS test store (DEMO). Hidden from the public website; its inventory is excluded from products.stock_quantity.';

insert into public.stores (slug, name, is_active, is_test)
values ('demo', 'DEMO', true, true)
on conflict (slug) do update
set name = excluded.name,
    is_active = true,
    is_test = true,
    updated_at = now();

drop policy if exists "public can read active stores" on public.stores;
create policy "public can read active stores"
  on public.stores
  for select
  to anon, authenticated
  using (is_active = true and is_test = false);

-- Website stock totals ignore test-store inventory.
create or replace function public.refresh_product_stock_totals(target_product_ids bigint[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform product.id
  from public.products product
  where product.id = any(coalesce(target_product_ids, array[]::bigint[]))
  order by product.id
  for update;

  update public.products product
  set
    stock_quantity = (
      select coalesce(sum(inventory.quantity), 0)::integer
      from public.product_store_inventory inventory
      join public.stores store on store.id = inventory.store_id
      where inventory.product_id = product.id
        and not store.is_test
    ),
    updated_at = now()
  where product.id = any(coalesce(target_product_ids, array[]::bigint[]));
end;
$$;

-- apply_pos_stocktake_update recalculates the total inline; route it through
-- the shared helper so test-store counts are ignored there too.
do $migration$
declare
  definition text;
  pattern text := $p$stock_quantity = \(\s+select coalesce\(sum\(inventory\.quantity\), 0\)::integer\s+from public\.product_store_inventory inventory\s+where inventory\.product_id = selected_product\.id\s+\)$p$;
  match_count integer;
begin
  definition := pg_get_functiondef('public.apply_pos_stocktake_update(bigint, text, bigint, integer, text)'::regprocedure);
  select count(*) into match_count from regexp_matches(definition, pattern, 'g');
  if match_count <> 1 then
    raise exception 'DEMO store patch for apply_pos_stocktake_update: expected 1 match, found %', match_count;
  end if;
  execute regexp_replace(definition, pattern, $r$stock_quantity = (
      select coalesce(sum(inventory.quantity), 0)::integer
      from public.product_store_inventory inventory
      join public.stores store on store.id = inventory.store_id
      where inventory.product_id = selected_product.id
        and not store.is_test
    )$r$, 'g');
end;
$migration$;
