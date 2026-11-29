import assert from 'node:assert/strict';

let handler;
const calls = [];
const background = [];
let releaseSync;
let syncOk = true;
globalThis.Deno = { env: { get: name => name === 'SUPABASE_SERVICE_ROLE_KEY' ? 'server-key' : name.endsWith('_URL') ? 'https://backend.test' : '' }, serve: fn => { handler = fn; } };
globalThis.EdgeRuntime = { waitUntil: work => background.push(work) };
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  calls.push({ url, body });
  if (url.endsWith('/verify_staff_store_access')) return Response.json({ ok: true, allowed: true });
  if (url.endsWith('/get_pos_sales_order_for_store')) {
    return body.target_order_code === 'POS-EXISTING'
      ? Response.json({ ok: true, order: { id: 'POS-EXISTING', items: [] } })
      : Response.json({ ok: false, message: 'Order not found' }, { status: 404 });
  }
  if (url.endsWith('/save_pos_sales_order_for_store')) {
    return Response.json({ ok: true, order: { id: body.payload.id, invoice_number: 77, items: body.payload.items } });
  }
  if (url.endsWith('/checkout_pos_cart_with_balances_for_store')) {
    return Response.json({ ok: true, order: { id: 'POS-NEW' }, balance_orders: [{ id: 'POS-OLD' }] });
  }
  if (url.endsWith('/pos-products')) {
    await new Promise(resolve => { releaseSync = resolve; });
    return Response.json(syncOk ? { ok: true } : { ok: false, message: 'Stock offline' }, { status: syncOk ? 200 : 500 });
  }
  throw new Error(`Unexpected request ${url}`);
};
await import('../supabase/functions/pos-sales-orders/index.ts');

const post = (body, search = '') => handler(new Request(`https://edge.test/${search}`, {
  method: 'POST',
  headers: { 'x-staff-session': 'session', 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
}));
const syncCalls = () => calls.filter(call => call.url.endsWith('/pos-products'));

// A new sale answers before the cross-project stock call finishes.
const saved = await (await post({ id: 'POS-1', store_db_code: 'toowong', items: [{ id: 5, qty: 1 }] })).json();
assert.equal(saved.ok, true);
assert.equal(saved.order.invoice_number, 77);
assert.equal(saved.inventory_sync_background, true);
assert.equal(saved.inventory_sync_pending, false);
assert.equal(background.length, 1, 'Stock sync is handed to the runtime');
await new Promise(resolve => setTimeout(resolve, 0));
assert.deepEqual(syncCalls().map(call => call.body.order_id), ['POS-1']);
releaseSync();
await background.shift();

// A failed background sync is retried once.
calls.length = 0; syncOk = false;
await post({ id: 'POS-2', store_db_code: 'toowong', items: [] });
for (let attempt = 0; attempt < 2; attempt += 1) {
  await new Promise(resolve => setTimeout(resolve, 0));
  releaseSync();
}
await background.shift();
assert.equal(syncCalls().length, 2);
syncOk = true;

// The confirming re-post of an existing sale still waits for the sync result.
calls.length = 0;
const confirming = post({ id: 'POS-EXISTING', store_db_code: 'toowong' });
await new Promise(resolve => setTimeout(resolve, 0));
releaseSync();
const confirmed = await (await confirming).json();
assert.equal(confirmed.inventory_sync_pending, false);
assert.equal(confirmed.inventory_sync_background, undefined);
assert.equal(background.length, 0);

// Balance checkouts move stock for the new sale and each paid invoice in the background.
calls.length = 0;
const balance = await (await post({ store_code: 'toowong', order: { id: 'POS-NEW', items: [] }, balances: [{ order_id: 'POS-OLD' }] }, '?mode=balance-checkout')).json();
assert.equal(balance.inventory_sync_background, true);
for (let index = 0; index < 2; index += 1) {
  await new Promise(resolve => setTimeout(resolve, 0));
  releaseSync();
}
await background.shift();
assert.deepEqual(syncCalls().map(call => call.body.order_id), ['POS-NEW', 'POS-OLD']);

console.log('PASS: sales answer before stock sync, failed syncs retry, confirming re-posts stay synchronous, balances sync in the background.');
