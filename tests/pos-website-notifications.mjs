import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../supabase/functions/pos-stock-transfers/index.ts', import.meta.url), 'utf8');
const stores = ['park-ridge', 'north-lakes', 'toowong', 'fairfield', 'booval', 'brassall'];
const base = {source:'website', fulfillment_method:'pickup', status:'submitted', fulfillment_status:'new', payment_status:'unpaid'};
const tables = {
  orders: stores.flatMap(store_slug => [
    {}, {status:'confirmed',payment_status:'paid',fulfillment_status:'queued'},
    {source:'test'}, {fulfillment_method:'shipping'}, {status:'cancelled'}, {status:'abandoned'},
    {payment_status:'refunded'}, {payment_status:'expired'}, {fulfillment_status:'completed'}
  ].map((changes,i)=>({...base,store_slug,order_code:store_slug+'-'+i,...changes}))),
  repair_bookings: stores.map(store_slug=>({store_slug,status:'new'})),
  pos_notification_reads: [], pos_notification_completions: []
};
const original = JSON.stringify(tables.orders);
const admin = {
  rpc:()=>({data:stores.map(destination_store_slug=>({destination_store_slug}))}),
  from(name) {
    let data = tables[name];
    return {
      select(){return this}, order(){return this}, limit(){return {data}},
      eq(k,v){data=data.filter(row=>row[k]===v);return this},
      in(k,v){data=data.filter(row=>v.includes(row[k]));return this},
      not(k,op,v){data=data.filter(row=>!v.includes(row[k]));return this},
      maybeSingle(){return {data:data[0]}},
      upsert(row){assert.ok(name.startsWith('pos_notification_'));tables[name].push(row);return {}},
      then(resolve){resolve({data})}
    };
  }
};
let access;
const handler = runInNewContext(stripTypeScriptTypes(source.slice(source.indexOf('const bookingFields'),source.indexOf('Deno.serve(')))+'\nhandleNotifications',{
  productAdminClient:()=>admin,callStaffRpc:()=>access,jsonResponse:(data,status=200)=>({...data,status})
});
for (const store of stores) {
  const code = store.replace('-','');
  const url = new URL('https://example.invalid/?store_code='+code);
  const call = (body,token='session')=>handler({method:body?'POST':'GET',json:()=>body},token,url);
  access={allowed:true,store_code:code,staff_id:0};
  assert.equal((await call(null,'')).status,401);
  const result=await call();
  assert.equal(result.status,200);
  assert.deepEqual(result.orders.map(row=>row.order_code),[store+'-0',store+'-1']);
  assert.equal(result.bookings.length,1);
  assert.equal(result.transfers.length,1);
  const key='website-order:'+store+'-0';
  const status={action:'read-status',keys:[key]};
  for (const action of ['mark-read','complete-task']) {
    assert.equal((await call({action,key:'website-order:'+stores.find(s=>s!==store)+'-0'})).status,404);
    assert.equal((await call({action,key})).status,200);
  }
  assert.equal((await call(status)).read_keys[0],key);
  access.staff_id=15;
  assert.equal((await call(status)).read_keys.length,0);
  assert.equal((await call(status)).completed_keys[0],key);
  for (const id of [undefined,null,-1,false,'',1.5]) {
    access.staff_id=id;
    assert.equal((await call()).status,403);
  }
  access={allowed:false,staff_id:0,store_code:code};
  assert.equal((await call()).status,403);
}
assert.equal(JSON.stringify(tables.orders),original);
console.log('PASS: 6 stores, staff 0, denied access, pickup eligibility, scoped reads and completions, unchanged orders');
