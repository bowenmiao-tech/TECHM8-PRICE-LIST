import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
const { parseHTML } = createRequire(import.meta.url)(process.env.LINKEDOM || 'linkedom');
const { PGlite } = await import(process.env.PGLITE ? pathToFileURL(process.env.PGLITE) : '@electric-sql/pglite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = await PGlite.create();
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
await db.exec(read('tests/fixtures/attendance-base.sql'));
await db.exec(read('supabase/migrations/20261228090000_add_staff_attendance.sql'));
await db.exec(read('supabase/migrations/20261229090000_attendance_hours_and_roster_notices.sql'));
await db.exec(read('supabase/migrations/20261229103000_attendance_roster_review.sql'));

await db.exec(read('supabase/migrations/20261229103001_roster_planning.sql'));
await db.exec(read('supabase/migrations/20270102083342_unified_store_roster.sql'));
// The two email functions run for real; only the mail provider is replaced, so nothing is ever sent.
const letters = [], handlers = {}, realFetch = globalThis.fetch;
let mailDown = false;
const secrets = { SUPABASE_URL: 'https://staff.invalid', SUPABASE_SERVICE_ROLE_KEY: 'k', STAFF_RESET_RELAY_SECRET: 's', RESEND_API_KEY: 'k', STAFF_RESET_FROM: 'TECHM8 <x@example.invalid>' };
globalThis.fetch = async (url, options = {}) => {
  url = String(url);
  if (url.includes('/rest/v1/rpc/')) {
    const name = url.split('/').pop(), body = JSON.parse(options.body), keys = Object.keys(body);
    try { return Response.json(await one(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`)})`, Object.values(body)) || null); }
    catch (error) { return Response.json({ message: error.message }, { status: 400 }); }
  }
  if (url.endsWith('/staff-roster-email-relay')) return handlers['staff-roster-email-relay'](new Request(url, options));
  if (url === 'https://api.resend.com/emails') { if (mailDown) return new Response('down', { status: 500 }); letters.push(JSON.parse(options.body)); return Response.json({ id: '1' }); }
  throw new Error('Unexpected fetch ' + url);
};
for (const name of ['attendance-roster-email', 'staff-roster-email-relay']) {
  globalThis.Deno = { env: { get: key => secrets[key] }, serve: handler => { handlers[name] = handler; } };
  await import(pathToFileURL(path.join(root, `supabase/functions/${name}/index.ts`)));
}
const one = async (sql, args) => Object.values((await db.query(sql, args)).rows[0])[0];
const today = await one(`select to_char(public.attendance_today(),'YYYY-MM-DD')`);

const delay = () => new Promise(r=>setTimeout(r,20));
const wait = async (check, what) => { for(let i=0;i<80;i++){if (check()) return; await delay()} throw new Error(what); };
const admin = payload=>one("select public.admin_attendance('admin',$1)", [payload]);
const phone = payload=>one("select public.roster_staff('staff-11',$1)",[payload]);
let download;
await db.exec("update public.attendance_settings set cycle_anchor = date_trunc('week',public.attendance_today())::date - 7");
await db.exec("insert into public.attendance_shifts(staff_id,store_id,work_date,start_time,end_time,published) values(12,2,public.attendance_today()-1,'09:00','17:00',true)");
const monday = await one("select to_char(date_trunc('week', public.attendance_today()),'YYYY-MM-DD')");
const seed={action:'save_shift',staff_id:12,store_id:2,work_date:today,start:'10:00',end:'16:00',break_minutes:30};
await admin(seed);
await admin({action:'publish', store_id:2,week_start:monday});
const mail = body=>handlers['attendance-roster-email'](new Request('https://mock.invalid/',{method:'POST',headers:{'x-admin-session':'admin'},body}));
assert.equal((await mail('{"staff_ids":"invalid"}')).status,400);
assert.equal((await mail('{')).status,400);
assert.equal(letters.length,0);
function load(file) {
  const {document}=parseHTML(read(file));
  const q=sel=>document.querySelector(sel);
  const prompts=[];
  const auth = {init:()=>Promise.resolve(),getToken:()=> 'admin',callRpc:(name,body)=>name==='admin_attendance'?admin(body.payload):phone(body.payload)};
  if(q('dialog')){
    q('dialog').showModal=()=>q('dialog').setAttribute('open','');
    q('dialog').close=()=>q('dialog').removeAttribute('open');
    Object.defineProperty(document.defaultView.HTMLFormElement.prototype,'elements',{get(){return new Proxy({}, {get:(_,key)=>this.querySelector('[name="'+key+'"][checked]')||this.querySelector('[name="'+key+'"]')})}});
    const proto=Object.getPrototypeOf(document.createElement('form'));
    if (!('elements' in document.createElement('form'))) Object.defineProperty(proto,'elements',{get(){return new Proxy({}, {get:(_,key)=>this.querySelector('[name="'+key+'"][checked]')||this.querySelector('[name="'+key+'"]')})}});
  }
  function FormData(form){return [...form.querySelectorAll('input[name]')].filter(x=>!x.disabled&&(!['checkbox','radio'].includes(x.type)||x.hasAttribute('checked'))).map(x=>[x.name,x.type==='checkbox'?'on':x.value])}
  const code=file==='schedule-admin.html'?read('schedule-admin.js'):q('script:not([src])').textContent;
  vm.runInNewContext(code,{document,Blob,URL:{createObjectURL:b=>{download=b;return "blob:mock"},revokeObjectURL:()=>{}},window:{Techm8StaffAuth:auth,TECHM8_SUPABASE:{url:'https://mock.invalid'}},console,FormData,confirm:text=>{prompts.push(text);return true;},setTimeout,clearTimeout,fetch:(_,options)=>mail(options.body)});
  return {q,prompts};
}
const {q,prompts}=load('schedule-admin.html');
await wait(()=>q('.roster'),'No roster');
assert.ok(q('.gap'));
q('[data-tab=overview]').click();
assert.equal(q('.board').querySelectorAll('[data-slot]').length,14);
q('[data-auto=all]').click();
assert.match(q('dialog').textContent,/Review suggested shifts/);
q('[data-close]').click();
q('[data-tab=roster]').click();
const alex='[data-cell="11|'+today+'"]';
assert.ok(q(alex));
q(alex).click();
assert.match(q('[data-duration]').textContent,/Net shift/);
q('dialog [name=note]').value='Check <front> door';
q('dialog form').onsubmit({preventDefault(){}});
await wait(()=>q('.draft'),'No draft');
q('[data-publish]').click();
await wait(()=>letters.length===1,'Did not send to selected recipient');
await wait(()=>!q('.draft'),'No published shift');
assert.deepEqual(letters[0].to,['alex@example.invalid']);
assert.match(letters[0].html,/Check &lt;front&gt; door/);
assert.match(prompts.at(-1),/Alex Test/);
assert.doesNotMatch(prompts.at(-1),/Blair Test/);
assert.deepEqual((await admin({action:'load'})).pending_email,['Blair Test']);
mailDown=true;
q('[data-email]').click();
await wait(()=>q('#toast').textContent.includes('No email reached')&&!q('#view').inert,'Failed email did not stay pending');
assert.equal(letters.length,1);
assert.deepEqual((await admin({action:'load'})).pending_email,['Blair Test']);
mailDown=false;
q('[data-email]').click();
await wait(()=>letters.length===2,'Retry');
assert.deepEqual(letters[1].to,['blair@example.invalid']);
await wait(()=>!q('[data-email]'),'Pending failed to clear');
q('[data-tab=timesheet]').click();
assert.match(q('#view').textContent,/Drafts excluded/);
q('[data-person="12"]').click();
assert.match(q('#view').textContent,/Estimated · No PIN/);
q('[data-export]').click();
assert.match(await download.text(),/Blair Test.*Park Ridge.*Estimated from published roster.*7\.50/);
q('[data-tab=settings]').click();
assert.match(q('#view').textContent,/Opening hours/);
const far=await one("select to_char(public.attendance_today()+56,'YYYY-MM-DD')");
const wk=await one("select to_char(date_trunc('week',public.attendance_today()+56),'YYYY-MM-DD')");
await admin({...seed,store_id:103,staff_id:11,work_date:far});
await admin({action:'publish',store_id:103,week_start:wk});
const staff=load('my-roster.html').q;
await wait(()=>staff('.update'),'No future reminder');
assert.match(staff('.day.today').textContent,/Booval/);
staff('[data-confirm]').click();
await wait(()=>staff('.day.today .ok'),'Shift confirmation did not persist');
assert.ok(Object.values((await admin({action:'load'})).responses).includes('Confirmed'));
staff('.update').click();
await wait(()=>staff('.day .time')&&!staff('.day.today'),'Cannot jump to later roster');
assert.equal(staff('.update'),null);
staff('#current').click();
await wait(()=>staff('.day.today'),'Cannot get back to today');
const day=await one("select to_char(public.attendance_today()+20,'YYYY-MM-DD')");
await phone({action:'leave',day,minutes:456,leave_type:'annual'});
q('[data-tab=requests]').click();
await wait(()=>q('[data-grant]'),'Missing manager approval');
q('[data-grant]').click();
await wait(()=>!q('[data-grant]')&&!q('#view').inert,'Leave approval failed');
assert.equal((await phone({action:'load'})).requests[0].status,'approved');
q('[data-tab=overview]').click();
q('[data-move="14"]').click();
await wait(()=>!q('#view').inert&&q('[data-auto=all]'),'Next fortnight failed');
q('[data-auto=all]').click();
assert.ok(q('dialog [name=pick0]'),'No suggestions for empty week');
q('dialog form').onsubmit({preventDefault(){}});
await wait(()=>q('.board .draft')&&!q('#view').inert,'Plan failed to save');
assert.equal(letters.length,2,'Approval and draft generation must not send mail');
console.log('Offline roster UI, scoped mail, retry, phone, approval and suggested drafts passed');
// Two shifts in one cell, independent editing, one combined email for staff ID zero.
await db.exec("insert into public.store_locations(id,store_code,store_name) values (20,'fairfield','Fairfield'),(21,'northlakes','North Lakes'),(22,'toowong','Toowong'),(23,'brassall','Brassall')");
await db.exec("insert into public.staff_directory(id,display_name,email,job_role) values (0,'Bowen','bowen@example.invalid','admin')");
q('[data-tab=roster]').click();
q('[data-move="14"]').click();
await wait(()=>q('[data-cell^="0|"]')&&!q('#view').inert,'Bowen missing');
assert.equal(q('#storeSelect'),null);
assert.equal(q('#view').querySelectorAll('.roster').length,1);
const key=q('[data-cell^="0|"]').dataset.cell;
const ownerCell=()=>q('[data-cell="'+key+'"]');
assert.match(ownerCell().closest('tr').textContent,/Bowen/);
ownerCell().click();
assert.equal(q('dialog').querySelectorAll('[data-pick-shop]').length,6);
for (const shop of ['parkridge','fairfield','northlakes','toowong','booval','brassall']) {
  assert.ok(q('.store-keys [data-prefer].shop-'+shop));
  assert.ok(q('dialog [data-pick-shop].shop-'+shop));
  assert.ok(read('schedule-admin.html').includes('.shop-'+shop+' { --tint:'));
}
q('[data-pick-shop="103"]').click();
const saveTimes=(start,end)=>{
  q('dialog [name=start]').value=start;
  q('dialog [name=end]').value=end;
  q('dialog form').onsubmit({preventDefault(){}});
};
saveTimes('09:00','12:00');
await wait(()=>q('.assignment.shop-booval')&&!q('#view').inert,'First shift failed');
q('[data-prefer="2"]').click();
assert.ok(q('.assignment.shop-booval'),'Default selection hid a store');
ownerCell().click();
assert.ok(q('dialog [data-pick-shop="2"][aria-pressed=true]'));
saveTimes('11:00','17:00');
await wait(()=>q('dialog .error').textContent.includes('Overlaps'),'Overlap was not blocked');
saveTimes('13:00','17:00');
await wait(()=>q('.assignment.shop-parkridge')&&!q('#view').inert,'Second shift failed');
assert.equal(q('.assignment.shop-booval').closest('td').querySelectorAll('[data-shift]').length,2);
q('.assignment.shop-parkridge').click();
saveTimes('13:00','16:30');
await wait(()=>q('.assignment.shop-parkridge').textContent.includes('16:30')&&!q('#view').inert,'Edit failed');
assert.match(q('.assignment.shop-booval').textContent,/09:00–12:00/);
q('[data-publish]').click();
await wait(()=>!q('.draft')&&!q('#view').inert,'Combined publish failed');
assert.equal(letters.length,3);
assert.deepEqual(letters[2].to,['bowen@example.invalid']);
assert.match(letters[2].html,/Booval/);
assert.match(letters[2].html,/Park Ridge/);
console.log('Bowen, unified roster edits, overlap protection and one combined email passed');
await db.close();
