// Runs the attendance migration in an in-process Postgres. Needs @electric-sql/pglite:
//   PGLITE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/attendance-rules.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(process.env.PGLITE ? pathToFileURL(process.env.PGLITE) : '@electric-sql/pglite');
const db = await PGlite.create();
const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
await db.exec(read('./fixtures/attendance-base.sql'));
await db.exec(read('../supabase/migrations/20261228090000_add_staff_attendance.sql'));
await db.exec(read('../supabase/migrations/20261229090000_attendance_hours_and_roster_notices.sql'));
await db.exec(read('../supabase/migrations/20261229103000_attendance_roster_review.sql'));
await db.exec(read('../supabase/migrations/20261229103001_roster_planning.sql'));
await db.exec(read('../supabase/migrations/20270102083342_unified_store_roster.sql'));
const one = async (sql, args) => Object.values((await db.query(sql, args)).rows[0])[0];
const pos = (who, payload) => one('select public.pos_attendance($1,$2)', [`staff-${who}`, { store_code: 'booval', device_token: 'd'.repeat(32), ...payload }]);
const admin = payload => one('select public.admin_attendance($1,$2)', ['admin', payload]);
const fails = (promise, text) => assert.rejects(promise, error => { assert.match(error.message, text); return true; });
const day = n => one(`select to_char(public.attendance_today()+${n},'YYYY-MM-DD')`);
const today = await day(0);

// Rounding agreed with the owner: up to 5 nothing, 6-15 is 15, 16-30 is 30.
for (const [raw, expected] of [[0,0],[5,0],[6,15],[15,15],[16,30],[30,30],[31,45],[45,45],[46,60]])
  assert.equal(await one('select public.attendance_rounded($1)', [raw]), expected, `late ${raw}`);

// Other stores are untouched.
assert.equal((await pos(12, { store_code: 'parkridge', action: 'status' })).enabled, false);
await fails(pos(13, { action: 'status' }), /access denied/i);

// Start, break, return, finish, resume.
let r = await pos(11, { action: 'status' });
assert.equal(r.me.state, 'none');
assert.deepEqual(r.team.map(x => x.name), ['Blair Test']);
assert.equal((await pos(11, { action: 'arrive', pin: '0000' })).ok, false);
await fails(pos(11, { action: 'break_start' }), /Start work/);
r = await pos(11, { action: 'arrive', pin: '1111' });
assert.equal(r.event, 'clock_in'); assert.equal(r.me.state, 'working');
r = await pos(11, { action: 'arrive', pin: '1111' });
assert.equal(r.event, null, 'a second PIN does not start work twice');
assert.equal((await pos(11, { action: 'break_start' })).me.state, 'break');
assert.equal((await pos(11, { action: 'break_start' })).event, null);
assert.equal((await pos(11, { action: 'arrive', pin: '1111' })).event, 'break_end');
assert.equal((await pos(11, { action: 'clock_out' })).me.state, 'ended');
assert.equal((await pos(11, { action: 'clock_out' })).event, null);
assert.equal((await pos(11, { action: 'arrive', pin: '1111' })).needs_confirm, 'resume');
assert.equal((await pos(11, { action: 'arrive', pin: '1111', confirm: 'resume' })).me.state, 'working');

// Colleague punches need the colleague's own PIN and do not change the operator.
assert.equal((await pos(11, { action: 'arrive', target_name: 'Blair Test', pin: '1111' })).ok, false);
r = await pos(11, { action: 'arrive', target_name: 'Blair Test', pin: '2222' });
assert.equal(r.target.state, 'working'); assert.equal(r.me.name, 'Alex Test');
assert.equal((await pos(11, { action: 'clock_out', target_name: 'Blair Test' })).ok, false);
await fails(pos(11, { action: 'arrive', target_name: 'Casey Test', pin: '3333' }), /not assigned/);
assert.equal(r.timesheet.length, 2);
assert.equal((await pos(1, { action: 'arrive', pin: '9999' })).exempt, true);

// Moving between two enabled stores closes the first one.
await db.exec(`insert into public.attendance_stores values (2, public.attendance_today())`);
assert.equal((await pos(12, { store_code: 'parkridge', action: 'arrive', pin: '2222' })).needs_confirm, 'transfer');
await pos(12, { store_code: 'parkridge', action: 'arrive', pin: '2222', confirm: 'transfer' });
assert.equal((await pos(12, { action: 'status' })).me.state, 'ended');
await db.exec(`delete from public.attendance_stores where store_id=2; delete from public.attendance_records; delete from public.attendance_audit`);

// New computers are flagged until approved.
await db.exec(`update public.attendance_settings set cycle_anchor = date_trunc('week', public.attendance_today() - 14)::date; update public.attendance_stores set enabled_on = public.attendance_today() - 60`);
const start = await one(`select to_char(cycle_anchor,'YYYY-MM-DD') from public.attendance_settings`);
const at = n => one(`select to_char($1::date+${n},'YYYY-MM-DD')`, [start]);
await pos(11, { action: 'arrive', pin: '1111' });
let data = await admin({ action: 'load' });
assert.ok(data.records[0].flags.includes('device') && data.records[0].needs_review);
await admin({ action: 'approve_device', id: data.devices.find(x => x.store_id === 103).id, label: 'Counter' });
data = await admin({ action: 'load' });
assert.ok(!data.records[0].flags.includes('device'));
await db.exec('delete from public.attendance_records');

// A finished day: 09:20 start on a 09:00-17:30 roster, 40 minute break, 17:10 finish.
const shift = { action: 'save_shift', staff_id: 11, store_id: 103, start: '09:00', end: '17:30', break_minutes: 30 };
await admin({ ...shift, work_date: await at(0) });
await fails(admin({ ...shift, work_date: await at(0) }), /overlapping/);
await fails(admin({ ...shift, work_date: await at(1), end: '08:00' }), /after the start/);
await fails(admin({ ...shift, staff_id: 13, work_date: await at(1) }), /not assigned/);
const record = { action: 'save_record', staff_id: 11, store_id: 103, work_date: await at(0), clock_in: '09:20', clock_out: '17:10', breaks: [{ start: '12:00', end: '12:40' }] };
await fails(admin(record), /reason/);
const load = async () => admin({ action: 'load', date: start });
await admin({ ...record, reason: 'test' });
let rec = (await load()).records[0];
assert.ok(rec.flags.includes('unrostered'), 'draft rosters do not count for lateness');
assert.equal((await admin({ action: 'publish', store_id: 103, week_start: start })).affected, 1);
rec = (await load()).records[0];
assert.equal(rec.worked_minutes, 430, 'pay minutes use the real start, not the rounded lateness');
assert.deepEqual([rec.late_actual, rec.late_minutes, rec.early_minutes, rec.break_minutes], [20, 30, 30, 40]);
assert.deepEqual([...rec.flags].sort(), ['early_leave', 'late', 'long_break']);

// Early arrival is paid from the roster start until approved.
await admin({ ...record, id: rec.id, clock_in: '08:30', clock_out: '17:30', breaks: [], reason: 'early' });
rec = (await load()).records[0];
assert.equal(rec.worked_minutes, 510); assert.ok(rec.flags.includes('early_arrival') && rec.flags.includes('no_break'));
await admin({ ...record, id: rec.id, clock_in: '08:30', clock_out: '17:30', breaks: [], reason: 'ok', early_approved: true });
rec = (await load()).records[0];
assert.equal(rec.worked_minutes, 540);
await fails(admin({ ...record, id: rec.id, breaks: [{ start: '12:00', end: '12:40' }, { start: '12:30', end: '12:50' }], reason: 'x' }), /break times/);
await fails(admin({ ...record, id: rec.id, breaks: [{ start: '08:00', end: '08:40' }], reason: 'x' }), /break times/);
assert.equal((await load()).records[0].worked_minutes, 540, 'a rejected edit changes nothing');

// Fortnight: 9h actual, one absence, 7.6h leave, an untracked store shift, copy week.
await admin({ ...shift, work_date: await at(1) });
await admin({ ...shift, staff_id: 12, store_id: 2, work_date: await at(1) });
await admin({ action: 'publish', store_id: 103, week_start: start });
await admin({ action: 'save_leave', staff_id: 11, work_date: await at(2), leave_type: 'annual', minutes: 456 });
let copied = await admin({ action: 'copy_week', store_id: 103, week_start: await at(7) });
assert.deepEqual([copied.affected, copied.skipped], [2, 0]);
copied = await admin({ action: 'copy_week', store_id: 103, week_start: await at(7) });
assert.deepEqual([copied.affected, copied.skipped], [0, 2]);
data = await load();
const sum = id => data.staff.find(x => x.id === id).summary;
assert.deepEqual([sum(11).target, sum(11).actual, sum(11).leave, sum(11).rostered], [4560, 540, 456, 1920]);
assert.equal(sum(11).absences, 1);
assert.equal(sum(12).untracked, 0, 'past drafts cannot count as worked');
await admin({ action: 'publish', store_id: 2, week_start: start });
data = await load();
assert.equal(sum(12).untracked, 480, 'published time at a store without PINs counts once');
assert.deepEqual(sum(12).estimates, [{work_date:await at(1),store_ids:[2],minutes:480}]);
assert.equal(sum(11).difference, sum(11).projected - 4560);
await admin({ action: 'save_staff', staff_id: 11, has_target: true, target_minutes: 4560, starts_on: await at(7) });
await admin({ action: 'save_staff', staff_id: 12, has_target: false });
data = await load();
assert.equal(sum(11).target, 2280, 'half a fortnight, half the target');
assert.equal(sum(12).target, null); assert.equal(sum(12).difference, null);

// Missing finish blocks locking; locking blocks edits; unlocking needs a reason.
await db.exec(`insert into public.attendance_records(staff_id,store_id,work_date,clock_in) select 12,103,cycle_anchor+3,(cycle_anchor+3+time '09:00') at time zone 'Australia/Brisbane' from public.attendance_settings`);
data = await load();
const open = data.records.find(x => x.staff_id === 12);
assert.ok(open.flags.includes('missing_out') && open.needs_review && open.worked_minutes === null);
await fails(admin({ action: 'lock', date: start }), /review/);
await admin({ action: 'delete_record', id: open.id, reason: 'mistake' });
await admin({ ...record, id:rec.id, clock_in:'09:08', reason:'Check frozen rounding' });
await admin({ action: 'lock', date: start });
assert.ok((await load()).locked_at);
await admin({action:'save_staff', staff_id:11, has_target:false});
await admin({action:'save_settings',cycle_anchor:start,default_target_minutes:4500,grace_minutes:30,step_minutes:30,week_alert_minutes:2700});
data = await load();
assert.equal(sum(11).target, 2280, 'target remains frozen after locking');
assert.equal(data.records[0].late_minutes, 15, 'new grace settings do not change a locked record');
assert.equal(await one('select grace_minutes from public.attendance_periods'),5);
await admin({action:'save_settings',cycle_anchor:start,default_target_minutes:4560,grace_minutes:5,step_minutes:15,week_alert_minutes:2700});
await fails(admin({ ...shift, work_date: await at(3) }), /locked/);
await fails(admin({ action: 'delete_record', id: rec.id, reason: 'x' }), /locked/);
await fails(admin({ action: 'delete_shift', id: data.shifts[0].id }), /locked/);
assert.equal((await load()).shifts.length, data.shifts.length);
await fails(admin({ action: 'lock', date: today }), /not finished/);
await fails(admin({ action: 'unlock', date: start }), /reason/);
await admin({ action: 'unlock', date: start, reason: 'fix' });
await fails(admin({ action: 'save_settings', cycle_anchor: await at(1), default_target_minutes: 4560, grace_minutes: 5, step_minutes: 15, week_alert_minutes: 2700 }), /Monday/);

// Staff see only their own published shifts.
const mine = await pos(12, { action: 'my_hours', offset: -1 });
assert.equal(mine.shifts.length, 1, 'the other-store shift was published'); assert.equal(mine.records.length, 0);
await fails(one('select public.admin_attendance($1,$2)', ['staff-11', { action: 'load' }]), /Invalid admin/);

// Browser roles can reach only the two entry points.
for (const role of ['anon', 'authenticated']) {
  await db.exec(`set role ${role}`);
  await fails(db.query('select * from public.attendance_records'), /permission denied/);
  await fails(db.query('select public.attendance_finish(1, now(), null)'), /permission denied/);
  assert.equal((await pos(11, { action: 'status' })).ok, true);
  await db.exec('reset role');
}
assert.ok((await load()).audit.some(x => x.reason === 'mistake' && x.before_data));

// Opening hours are the default shift, and only complete days are stored.
const booval = async () => (await load()).stores.find(x => x.code === 'booval').hours;
assert.deepEqual((await booval())[4], { open: '09:00', close: '18:00' }); assert.deepEqual((await booval())[7], { open: '10:00', close: '16:00' });
await admin({ action: 'save_hours', store_id: 103, hours: { 1: { open: '08:30', close: '17:00' } } });
assert.deepEqual(await booval(), { 1: { open: '08:30', close: '17:00' } });
await fails(admin({ action: 'save_hours', store_id: 103, hours: { 1: { open: '17:00', close: '09:00' } } }), /check/);
assert.deepEqual(await booval(), { 1: { open: '08:30', close: '17:00' } });

// Notices: drafts and past shifts are silent; publishing, changing and removing an upcoming shift are not.
await db.exec('delete from public.attendance_shifts; delete from public.attendance_roster_notices');
const mail = () => one('select public.attendance_roster_mail($1)', ['admin']);
const mailed = person => db.query('select public.attendance_roster_mailed($1,$2,$3)', ['admin', person.staff_id, person.changed_at]);
const phone = who => one('select public.my_attendance($1,0)', [`staff-${who}`]);
const changed = async who => (await pos(who, { action: 'status' })).me.roster_changed;
const next = { action: 'save_shift', staff_id: 11, store_id: 103, work_date: today, start: '09:00', end: '17:00', break_minutes: 30, note: 'Keys' };
await admin(next);
await db.exec(`insert into public.attendance_shifts(staff_id,store_id,work_date,start_time,end_time,published) values (12,103,public.attendance_today()-1,'09:00','17:00',true)`);
assert.deepEqual(await mail(), []); assert.equal(await changed(11), false);
const monday = await one(`select to_char(date_trunc('week',public.attendance_today()),'YYYY-MM-DD')`);
await admin({ action: 'publish', store_id: 103, week_start: monday });
assert.deepEqual((await load()).pending_email, ['Alex Test']); assert.equal(await changed(11), true); assert.equal(await changed(12), false);
let [letter] = await mail();
assert.deepEqual(letter.shifts, [{ date: today, start: '09:00', end: '17:00', break_minutes: 30, store: 'Booval', note: 'Keys' }]);
const live = { id: await one('select id from public.attendance_shifts where staff_id=11') };
await admin({ ...next, id: live.id, start: '10:00' });
await mailed(letter);
assert.equal((await mail()).length, 1, 'a change made while the email was being sent stays pending');
await mailed((await mail())[0]);
assert.deepEqual(await mail(), []);
await admin({ ...next, id: live.id, start: '10:00' });
assert.deepEqual(await mail(), [], 'saving without a change is silent');
const seen = await phone(11);
assert.equal(seen.name, 'Alex Test'); assert.equal(seen.shifts[0].start, '10:00'); assert.equal(await changed(11), false);
assert.equal((await phone(12)).shifts.some(x => x.work_date === today), false, 'nobody sees a colleague');
await fails(one('select public.my_attendance($1,0)', ['nobody']), /expired/);
await admin({ action: 'delete_shift', id: live.id });
[letter] = await mail();
assert.deepEqual(letter.shifts, []); assert.equal(await changed(11), true);
await fails(one('select public.attendance_roster_mail($1)', ['staff-11']), /Invalid admin/);
for (const role of ['anon', 'authenticated']) {
  await db.exec(`set role ${role}`);
  await fails(mail(), /permission denied/); await fails(mailed(letter), /permission denied/);
  await fails(db.query('select public.attendance_my_hours(12,0)'), /permission denied/);
  await fails(db.query('select * from public.attendance_roster_notices'), /permission denied/);
  assert.equal((await phone(11)).ok, true);
  await db.exec('reset role');
}
// A reminder is cleared only by opening the relevant dates, including later fortnights.
const far = await day(57);
const farMonday = await one("select to_char(date_trunc('week',$1::date),'YYYY-MM-DD')", [far]);
await admin({ ...next, work_date: far });
const farLoad = () => admin({ action: 'load', date: far });
let future = (await farLoad()).shifts[0];
const oldDrafts = { [future.id]: future.updated_at };
await admin({ ...next, work_date: far, id: future.id, start: '10:00', expected_at: future.updated_at });
await fails(admin({ ...next, work_date: far, id: future.id, expected_at: future.updated_at }), /shift changed/);
await fails(admin({ action: 'delete_shift', id: future.id, expected_at: future.updated_at }), /shift changed/);
await fails(admin({ action: 'publish', store_id: 103, week_start: farMonday, expected_drafts: oldDrafts }), /Drafts changed/);
future = (await farLoad()).shifts[0];
await admin({ action: 'publish', store_id: 103, week_start: farMonday, expected_drafts: { [future.id]: future.updated_at } });
const current = await phone(11);
assert.ok(current.last_offset >= 4);
assert.deepEqual(current.unread_offsets, [current.last_offset]);
assert.equal(await changed(11), true, 'opening this fortnight cannot mark future shifts seen');
assert.equal((await mail())[0].shifts[0].date, far);
const remote = await one("select public.my_attendance('staff-11',$1)", [current.last_offset]);
assert.equal(remote.shifts[0].work_date, far);
assert.equal(await changed(11), false);

// Copies must respect store closures, leave and actual employment limits.
await db.exec("delete from public.attendance_shifts; delete from public.attendance_leave; delete from public.attendance_staff_settings");
const mon = await one("select to_char($1::date+14,'YYYY-MM-DD')", [monday]);
const plus = n => one("select to_char($1::date+$2::int,'YYYY-MM-DD')", [mon,n]);
const copy = { action: 'copy_week', store_id: 103, week_start: mon };
await admin({ ...next, work_date: await plus(-7) });
await admin({ ...next, work_date: await plus(-6) });
await fails(admin({ ...copy, week_start: await plus(-1) }), /Monday/);
await fails(admin({ ...copy, action: 'publish', week_start: await plus(-1) }), /Monday/);
const leave = { action: 'save_leave', staff_id: 11, work_date: mon, minutes: 240, leave_type: 'personal', expected_at: null };
await admin(leave);
await fails(admin(leave), /Leave changed/);
assert.equal((await admin(copy)).skipped, 2);
await fails(admin({ ...next, work_date: mon }), /Leave/);
const onLeave = (await admin({ action:'load', date:mon })).leave[0];
await admin({ action: 'delete_leave', id:onLeave.id, expected_at:onLeave.updated_at });
await admin({ action: 'save_staff', staff_id: 11, has_target: true, ends_on: await plus(-1) });
await fails(admin({ ...next, work_date: mon }), /employment/);
assert.equal((await admin(copy)).affected, 0);
await admin({ action: 'save_staff', staff_id: 11, has_target: true });
assert.equal((await admin(copy)).affected, 1, 'only Monday is open');
await fails(admin(leave), /already has shifts/);
await db.exec("update public.staff_directory set active=false where id=11");
await fails(admin({ ...copy, action:'publish' }), /ineligible/);
assert.ok((await admin({action:'load', date:mon})).staff.some(x=>x.id===11), 'inactive drafts are visible for removal');
await db.exec("update public.staff_directory set active=true where id=11");

// Cross-store coverage, one leave deduction, and a timesheet protected against stale edits.
await admin({ ...next, staff_id:12, work_date:mon, start:'09:00', end:'13:00', break_minutes:0 });
await fails(admin({ ...next, staff_id:12, store_id:2, work_date:mon, start:'12:45' }), /overlap/);
const tight = { ...next, staff_id:12, store_id:2, work_date:mon, start:'13:00', end:'17:00', break_minutes:0 };
await fails(admin(tight), /Travel/);
await admin({ ...tight, approve_travel:true });
await admin({ ...leave, staff_id:12, confirm_leave:true, minutes:60 });
const planning = (await admin({action:'load', date:mon})).staff.find(s=>s.id===12);
assert.equal(planning.summary.upcoming, 420);
assert.equal(planning.published_summary.upcoming, 0);
const original = (await load()).records[0];
await admin({ ...record, id: original.id, expected_record: original, reason:'Updated' });
await fails(admin({ action:'delete_record', id:original.id, expected_record:original, reason:'Stale' }), /times changed/);
await fails(one('select public.admin_attendance(null,$1)', [{action:'load'}]), /Invalid admin/);

// Independent planning fixtures.
await db.exec(`truncate public.attendance_shifts,public.attendance_leave,public.attendance_records,public.attendance_staff_settings,
 public.attendance_roster_notices,public.roster_requests,public.roster_unavailable cascade;
 insert into public.attendance_store_hours values(103,2,'09:00','17:00'),(103,3,'09:00','17:00');`);
const employee = (id,v) => one("select public.roster_staff($1,$2)",['staff-'+id,v]);
const readWeek = () => admin({action:'load',date:mon});
const input = {...next,work_date:mon,start:'09:00',end:'17:00'};
const publish = () => admin({action:'publish',store_id:103,week_start:mon});
const myself = id => employee(id,{action:'load',offset:1});
const byDay = async (id,day) => (await readWeek()).shifts.find(x=>x.staff_id===id && x.work_date===day);
const decide = async (id,action='approve_request',args={})=>{
 const request=(await readWeek()).requests.find(x=>x.id===id);
 return admin({action,id,version:request.version,...args});
};
await fails(employee(404,{action:'load'}),/Sign in/);
await db.exec("set role anon");
await fails(db.query("select * from public.roster_requests"),/permission/);
await fails(db.query("select public.attendance_admin_core('admin','{}')"),/permission/);
assert.equal((await myself(11)).ok,true);
await db.exec("reset role");
await employee(11,{action:'block',day:mon,start:'10:00',end:'12:00'});
await fails(admin(input),/unavailable/);
const block=(await myself(11)).blocks[0];
await fails(employee(12,{action:'unblock',id:block.id}),/changed/);
await employee(11,{action:'unblock',id:block.id});
await admin({action:'closure',store_id:103,work_date:mon,closed:true});
await fails(admin(input),/closed/);
await admin({action:'closure',store_id:103,work_date:mon,closed:false});
const second={...input,staff_id:12,work_date:await plus(1)};
const plan={action:'plan',week_start:mon,items:[input,second]};
await fails(admin({...plan,items:[input,{...second,staff_id:13}]}),/not assigned/);
assert.equal((await readWeek()).shifts.length,0,'failed batch rolls back');
assert.equal((await admin(plan)).affected,2);
await fails(admin(plan),/Coverage/);
await employee(11,{action:'block',day:mon});
await fails(publish(),/unavailable/);
await employee(11,{action:'unblock',id:(await myself(11)).blocks[0].id});
assert.equal((await publish()).affected,2);
await fails(employee(11,{action:'block',day:mon}),/Published/);
let offered=await byDay(11,mon);
assert.equal((await readWeek()).responses[offered.id],undefined);
const offset=await one("select ($1::date-public.attendance_period_start(public.attendance_today()))/14",[mon]);
const mineNow=await employee(11,{action:'load',offset});
assert.equal(mineNow.shifts[0].id,offered.id);
assert.equal((await readWeek()).responses[offered.id],'Viewed');
const confirm={action:'confirm',id:offered.id,version:offered.updated_at};
await fails(employee(12,confirm),/Shift changed/);
await employee(11,confirm);
assert.equal((await readWeek()).responses[offered.id],'Confirmed');
await admin({...input,id:offered.id,note:'New instructions'});
assert.equal((await readWeek()).responses[offered.id],undefined);
await fails(employee(11,confirm),/Shift changed/);
offered=await byDay(11,mon);
const ask={action:'offer',id:offered.id,version:offered.updated_at,colleague:12};
await fails(employee(11,{...ask,colleague:13}),/eligible/);
const invite=await employee(11,ask);
assert.equal((await myself(13)).requests.length,0);
await fails(employee(13,{action:'accept',id:invite.id}),/no longer/);
await fails(decide(invite.id),/changed/);
const back=await byDay(12,second.work_date);
await employee(12,{action:'accept',id:invite.id,return_id:back.id,return_version:back.updated_at});
await fails(decide(invite.id),/changed/);
const counter=(await myself(11)).requests.find(x=>x.id===invite.id);
assert.equal(counter.status,'countered');
await employee(11,{action:'agree',id:invite.id,version:counter.version});
await decide(invite.id);
assert.equal((await byDay(12,mon)).note,'','staff-specific notes are not transferred');
assert.ok(await byDay(11,second.work_date));
await fails(decide(invite.id),/changed/);
const own=await byDay(12,mon);
const cover=await employee(12,{action:'offer',id:own.id,version:own.updated_at,colleague:11});
await employee(11,{action:'accept',id:cover.id});
await decide(cover.id);
assert.ok(await byDay(11,mon));
const leaveRequest=await employee(11,{action:'leave',day:mon,leave_type:'annual',minutes:456});
await fails(decide(leaveRequest.id),/Review all/);
const review=(await readWeek()).requests.find(x=>x.id===leaveRequest.id);
assert.equal(review.affected.length,1);
await decide(leaveRequest.id,'approve_request',{replace_shifts:{[review.affected[0].id]:review.affected[0].version}});
assert.equal(await byDay(11,mon),undefined);
assert.equal((await readWeek()).leave[0].minutes,456);
const moved=await byDay(11,second.work_date);
const move={action:'move',id:moved.id,version:moved.updated_at,staff_id:12,store_id:2,work_date:second.work_date};
await fails(admin({...move,staff_id:11}),/assignments/);
assert.ok(await byDay(11,second.work_date));
await admin(move);
assert.equal((await byDay(12,second.work_date)).store_id,2);
assert.equal((await byDay(12,second.work_date)).published,true);
await fails(admin(move),/changed/);
const cancelled=await employee(12,{action:'leave',day:mon,leave_type:'unpaid',minutes:300});
await employee(12,{action:'withdraw',id:cancelled.id});
await fails(decide(cancelled.id),/changed/);
await admin({action:'rules',travel:40,daily:9,rest:11,days:5,delay:0});
assert.equal((await readWeek()).rules.travel,40);
await db.exec("insert into public.attendance_shifts(staff_id,store_id,work_date,start_time,end_time,published) values(11,103,public.attendance_today(),'00:00','23:59',true)");
assert.equal((await admin({action:'alerts'})).alerts.length,1);
await pos(11,{action:'arrive',pin:'1111'});
assert.equal((await admin({action:'alerts'})).alerts.length,0);
console.log('Planning, atomic drafts, leave, swaps, notices, permissions and PIN alerts passed');

// Owner eligibility is independent of POS store permissions and PIN tracking.
await db.exec("insert into public.staff_directory(id,display_name,email,job_role) values (0,'Bowen','techm8contact@gmail.com','admin')");
const owner=(await admin({action:'load'})).staff.find(p=>p.id===0);
assert.equal(owner.name,'Bowen');
assert.equal(owner.pin_exempt,true);
assert.deepEqual(owner.store_ids,[2,103]);
assert.equal(await one('select public.staff_has_store_access(0,2)'),false);
assert.equal(await one('select public.attendance_can_schedule(0,3,public.attendance_today())'),false);
assert.equal(await one("select has_function_privilege('anon','public.attendance_store_admin(text,jsonb)','execute')"),false);
await fails(one("select public.admin_attendance('invalid',$1)",[{action:'copy_all',week_start:mon}]),/Invalid admin/);
const ownerWeek=await one("select to_char(date_trunc('week',public.attendance_today()+84),'YYYY-MM-DD')");
const ownerShift={action:'save_shift',staff_id:0,work_date:ownerWeek,break_minutes:0};
await admin({...ownerShift,store_id:103,start:'09:00',end:'12:00'});
const snapshot=()=>one("select jsonb_object_agg(id,updated_at) from public.attendance_shifts where work_date=$1",[ownerWeek]);
const batch={action:'publish_all',week_start:ownerWeek,expected_drafts:await snapshot()};
await admin({...ownerShift,store_id:2,start:'13:00',end:'17:00'});
await fails(admin(batch),/Drafts changed/);
assert.equal(await one("select count(*)::int from public.attendance_shifts where work_date=$1 and published",[ownerWeek]),0);
assert.equal((await admin({...batch,expected_drafts:await snapshot()})).affected,2);
const following=await one("select to_char($1::date+7,'YYYY-MM-DD')",[ownerWeek]);
assert.equal((await admin({action:'copy_all',week_start:following})).affected,2);
assert.equal(await one("select count(distinct store_id)::int from public.attendance_shifts where staff_id=0 and work_date=$1 and not published",[following]),2);
console.log('Attendance rules and atomic all-store publishing and copying passed');
await db.close();
