-- Run with psql. All fixtures and changes are rolled back.
begin;
create temp table performance_test_results(store_code text, date_from date, date_to date, original_ms numeric, optimized_ms numeric, unchanged boolean) on commit drop;
\ir performance-report-baseline.sql
\ir ../supabase/migrations/20261212102145_speed_up_pos_performance_report.sql

-- Ignore undefined ordering of equal-value category/order/payment rows.
create function pg_temp.canonical_performance(report jsonb) returns jsonb language sql as $$
  select report || jsonb_build_object(
    'categories',coalesce((select jsonb_agg(c || jsonb_build_object('orders',coalesce((select jsonb_agg(o order by o->>'order_code') from jsonb_array_elements(c->'orders') o),'[]'::jsonb)) order by c->>'type') from jsonb_array_elements(report->'categories') c),'[]'::jsonb),
    'payment_totals',coalesce((select jsonb_agg(p order by p->>'method') from jsonb_array_elements(report->'payment_totals') p),'[]'::jsonb)
  );
$$;
do $$
declare
  token text := extensions.gen_random_uuid()::text;
  staff_value bigint;
  sample record;
  original jsonb;
  optimized jsonb;
  started timestamptz;
  before_ms numeric;
  after_ms numeric;
  denied boolean := false;
begin
  select id into staff_value from public.staff_directory where active and lower(trim(email))='techm8contact@gmail.com' limit 1;
  assert staff_value is not null;
  insert into public.staff_sessions(staff_id,session_hash,token_digest,expires_at)
  values(staff_value,extensions.crypt(token,extensions.gen_salt('bf')),encode(extensions.digest(token,'sha256'),'hex'),now()+interval '5 minutes');
  for sample in select * from (values
    ('parkridge',date '2026-12-12',date '2026-12-12'),
    ('parkridge',date '2026-12-01',date '2026-12-12'),
    ('toowong',date '2026-12-01',date '2026-12-12'),
    ('fairfield',date '2026-11-01',date '2026-11-30'),
    ('northlakes',date '2026-12-01',date '2026-12-12'),
    ('booval',date '2020-01-01',date '2020-01-01')
  ) cases(store_code,from_date,to_date) loop
    started:=clock_timestamp();
    original:=pg_temp.performance_report_enriched_baseline(token,sample.store_code,sample.from_date,sample.to_date,1000);
    before_ms:=extract(epoch from clock_timestamp()-started)*1000;
    started:=clock_timestamp();
    optimized:=public.get_pos_performance_report(token,sample.store_code,sample.from_date,sample.to_date,1000);
    after_ms:=extract(epoch from clock_timestamp()-started)*1000;
    assert pg_temp.canonical_performance(original)=pg_temp.canonical_performance(optimized), 'Report values or invoice details changed';
    insert into performance_test_results values(sample.store_code,sample.from_date,sample.to_date,before_ms,after_ms,true);
  end loop;
  begin perform public.get_pos_performance_report(token,'parkridge',date '2026-12-12',date '2026-12-01',300);
  exception when others then denied:=sqlerrm='Start date must not be after end date';end;
  assert denied, 'Date validation lost';
  assert not has_function_privilege('anon','public.get_pos_performance_report_before_store_credit(text,text,date,date,integer)','execute');
end;
$$;
select * from performance_test_results;
rollback;
