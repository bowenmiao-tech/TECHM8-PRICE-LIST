import assert from 'node:assert/strict';

let handler;
const calls = [];
const jobs = [
  { id: 'RJB-PAID', status: 'approved', invoiced: true },
  { id: 'RJB-DONE', status: 'completed', invoiced: true },
  { id: 'RJB-UNPAID', status: 'approved', invoiced: false },
  { id: 'RJB-OTHER', status: 'in_progress', invoiced: true }
];
globalThis.Deno = { env: { get: name => name === 'SUPABASE_URL' ? 'https://backend.test' : 'server-key' }, serve: fn => { handler = fn; } };
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  calls.push({ url, body });
  if (url.endsWith('/pos_authorized_actor')) return Response.json({ ok: true, store_code: 'toowong', staff_name: 'Verified staff' });
  if (url.endsWith('/get_pos_repair_ticket_for_store')) return Response.json({ ok: true, ticket: { id: 'RPR-1', jobs, fresh: 'loaded' } });
  if (url.endsWith('/complete_pos_repair_ticket_job')) {
    return Response.json({ ok: true, ticket: { id: 'RPR-1', jobs, fresh: `completed ${body.payload.job_code}` } });
  }
  throw new Error(`Unexpected request ${url}`);
};
await import('../supabase/functions/pos-repair-tickets/index.ts');

const request = (body, token = 'session') => handler(new Request('https://edge.test', {
  method: 'POST',
  headers: { 'x-staff-session': token, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
}));
const body = {
  store_code: 'toowong', ticket_code: 'RPR-1', action: 'complete-paid-jobs', staff_name: 'Spoofed',
  job_codes: ['RJB-PAID', 'RJB-DONE', 'RJB-UNPAID']
};

assert.equal((await request(body, '')).status, 401);
calls.length = 0;
const response = await request(body);
assert.equal(response.status, 200);
const payload = await response.json();
const completes = calls.filter(call => call.url.endsWith('/complete_pos_repair_ticket_job'));
assert.deepEqual(completes.map(call => call.body.payload.job_code), ['RJB-PAID'],
  'Only paid, invoiced, unfinished jobs on this invoice are completed');
assert.equal(completes[0].body.payload.staff_name, 'Verified staff');
assert.deepEqual(payload.completed, ['RJB-PAID']);
assert.equal(payload.ticket.fresh, 'completed RJB-PAID', 'The card returned is the one after completion');

calls.length = 0;
const noJobs = await (await request({ ...body, job_codes: [] })).json();
assert.equal(noJobs.ticket.fresh, 'loaded');
assert.equal(calls.filter(call => call.url.endsWith('/complete_pos_repair_ticket_job')).length, 0);

console.log('PASS: complete-paid-jobs completes only the paid jobs in one request and returns the fresh card.');
