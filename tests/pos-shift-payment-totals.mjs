// Isolated Postgres fixture. Run with @electric-sql/pglite installed or PGLITE=/.../dist/index.js.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(process.env.PGLITE ? pathToFileURL(process.env.PGLITE) : '@electric-sql/pglite');
const db = await PGlite.create();
const migration = readFileSync(new URL('../supabase/migrations/20261231073206_speed_up_pos_shift_payment_totals.sql', import.meta.url), 'utf8');
try {
  // A has a partial payment, its balance is collected on B. C belongs to another store.
  // Include a malformed cross-store reference and a payment on a shiftless order.
  await db.exec(`
create table public.pos_store_shifts(store_id bigint, shift_code text);
create table public.pos_sales_orders(id bigint, store_id bigint, shift_id text, total numeric, amount_paid numeric, payment_status text);
create table public.pos_sales_order_payments(sales_order_id bigint, shift_id text, method text, amount numeric);
create table public.pos_sales_refunds(store_id bigint, shift_id text, method text, amount numeric);
create table public.pos_used_device_acquisitions(store_id bigint, shift_id text, payout_method text, payout_amount numeric);
create function public.is_valid_staff_session(text) returns boolean language sql as $$ select $1='test' $$;
insert into public.pos_store_shifts values (2,'A'),(2,'B'),(1,'C'),(1,'D');
insert into public.pos_sales_orders values(11,2,'A',100,80,'deposit'),(12,2,'B',50,50,'paid'),(13,1,'C',50,50,'paid'),(14,2,null,20,20,'paid');
insert into public.pos_sales_order_payments values(11,null,'card',30),(11,'B','cash',50),(12,'B','card',50),(13,'B','card',50),(14,'B','Store Credit',20);
insert into public.pos_sales_refunds values(2,'B','cash',25);
insert into public.pos_used_device_acquisitions values(2,'B','cash',10);
insert into public.pos_sales_order_payments values(11,'A','card',10),(11,'A','card',10);
`);
  await db.exec('begin;\n' + migration + '\ncommit;');
  const totals = async (code, token = 'test') => (await db.query(
    'select public.get_pos_shift_payment_totals_before_store_credit($1,$2) as result', [token, code]
  )).rows[0].result;
  const a = await totals('A');
  assert.equal(a.order_count, 1);
  assert.equal(a.deposit_balance_outstanding, 20);
  assert.equal(a.gross_sales, 50);
  assert.deepEqual(a.payment_totals, [{method:'card', received:50, refunded:0, paid_out:0, amount:50}]);
  const b = await totals('B');
  // Store credit is removed by the existing outer function, after this helper.
  assert.equal(b.gross_sales, 120);
  assert.equal(b.used_device_acquisition_spend, 10);
  assert.equal(b.used_device_acquisition_count, 1);
  assert.deepEqual(b.payment_totals.find(p=>p.method==='cash'),
    {method:'cash', received:50, refunded:25, paid_out:10, amount:15});
  assert.equal(b.payment_totals.find(p=>p.method==='card').received, 50);
  assert.equal(b.payment_totals.find(p=>p.method==='Store Credit').received, 20);
  assert.equal((await totals('C')).gross_sales, 0);
  assert.deepEqual((await totals('D')).payment_totals, []);
  await assert.rejects(totals('A','invalid'), /Invalid session/);
  await assert.rejects(totals('unknown'), /Shift not found/);
  console.log('Shift totals and payment attribution passed');
} finally {
  await db.close();
}
