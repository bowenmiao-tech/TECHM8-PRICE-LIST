// Drives the real POS and admin pages against the real attendance SQL in an in-process Postgres.
//   PGLITE=/path/to/@electric-sql/pglite/dist/index.js [SHOTS=dir] node tests/attendance-browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const { PGlite } = await import(process.env.PGLITE ? pathToFileURL(process.env.PGLITE) : '@electric-sql/pglite');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = await PGlite.create();
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
await db.exec(read('tests/fixtures/attendance-base.sql'));
await db.exec(read('supabase/migrations/20261228090000_add_staff_attendance.sql'));
const one = async (sql, args) => Object.values((await db.query(sql, args)).rows[0])[0];
const today = await one(`select to_char(public.attendance_today(),'YYYY-MM-DD')`);

const server = http.createServer((request, response) => {
  try {
    const name = new URL(request.url, 'http://x').pathname;
    response.setHeader('Content-Type', name.endsWith('.js') ? 'application/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
    response.end(fs.readFileSync(path.join(root, name)));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let shift = null, attendanceDown = false;
const profile = id => db.query('select * from public.staff_directory where id=$1', [id]).then(({ rows: [s] }) => ({ ok: true, staff_id: s.id, staff_name: s.display_name, staff_email: s.email, job_role: 'staff', default_store_code: 'booval', default_store_name: 'Booval' }));
async function rpc(name, body) {
  const id = Number(String(body.session_token || '').replace('staff-', ''));
  switch (name) {
    case 'verify_staff_session': return id ? profile(id) : { ok: false };
    case 'verify_admin_session': return { ok: body.session_token === 'admin' };
    case 'revoke_staff_session': return { ok: true };
    case 'verify_staff_store_access': return { ok: true, allowed: true };
    case 'get_daily_report_setup': { const p = await profile(id); return { ok: true, stores: [], staff: [{ id, display_name: p.staff_name, email: p.staff_email, assigned_stores: [{ store_code: 'booval', store_name: 'Booval', is_primary: true }] }] }; }
    case 'verify_staff_pin': return one('select public.verify_staff_pin($1,$2,$3)', [body.session_token, body.target_staff_name, body.input_pin]);
    case 'pos_attendance': if (attendanceDown) throw new Error('Attendance offline'); return one('select public.pos_attendance($1,$2)', [body.session_token, body.payload]);
    case 'admin_attendance': return one('select public.admin_attendance($1,$2)', [body.session_token, body.payload]);
    case 'pos_daily_close':
      if (body.payload.action === 'submit') { closed = body.payload; shift = null; return { ok: true, report_code: 'DR-1' }; }
      return { ok: true, date: today, staff: 'Alex Test', store: 'Booval', opening: 250, system: { cash: 0, card: 0 }, slip: {}, version: 'v1', repairs: [], sales: [], buybacks: [], existing: null, staff_names: ['Alex Test', 'Blair Test'], prior_expense: 0, inventory: [], draft: null };
    default: return { ok: true };
  }
}
let closed = null;
async function newContext() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/New_York' });
  context.setDefaultTimeout(8000);
  await context.route('https://**/*', async route => {
    const request = route.request(), url = new URL(request.url()), headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      try { return await route.fulfill({ json: await rpc(url.pathname.split('/').pop(), request.postDataJSON()) ?? {}, headers }); }
      catch (error) { return route.fulfill({ status: 400, json: { message: error.message }, headers }); }
    }
    if (url.pathname.endsWith('/pos-shared-state')) {
      const isShift = url.searchParams.get('resource') === 'shift' || request.postDataJSON()?.resource === 'shift';
      return route.fulfill({ json: isShift ? { ok: true, shift } : { ok: true, customers: [], carts: [], held_carts: [] }, headers });
    }
    if (url.pathname.includes('/functions/v1/')) return route.fulfill({ json: { ok: true, products: [], data: [], tickets: [], orders: [], has_more: false }, headers });
    return route.abort();
  });
  return context;
}
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, name) });
const errors = [];
const watchErrors = page => { page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept()); return page; };
const stateOf = id => one('select public.attendance_state($1,103)', [id]).then(value => value.state);

try {
  // ---- Admin: roster, publish ----
  const adminContext = await newContext();
  await adminContext.addInitScript(() => { for (const s of [localStorage, sessionStorage]) s.setItem('techm8_admin_session_token', 'admin'); });
  const admin = watchErrors(await adminContext.newPage());
  await admin.goto(`${base}/schedule-admin.html`);
  await admin.locator('.roster').waitFor();
  assert.equal(await admin.locator('#storeSelect option:checked').textContent(), 'Booval');
  await admin.locator(`[data-cell="11|${today}"]`).click();
  await admin.locator('dialog [name=start]').fill('00:00'); await admin.locator('dialog [name=end]').fill('23:59');
  await admin.locator('dialog [type=submit]').click();
  await admin.locator('.chip.draft').waitFor();
  await admin.locator('[data-publish]').click();
  await admin.locator('.chip:not(.draft)').waitFor();
  await shot(admin, 'admin-roster.png');

  // ---- POS: login starts work ----
  const context = await newContext();
  await context.addInitScript(() => { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); for (const s of [localStorage, sessionStorage]) s.setItem('techm8_staff_session_token', 'staff-11'); localStorage.setItem('techm8_pos_store_id', 'booval'); } });
  const openShift = shift = { id: 'S1', business_date: today, status: 'open', opened_by: 'Alex Test', opened_at: new Date().toISOString(), opening_confirmed_at: new Date().toISOString(), opening_cash_total: 250 };
  const pos = watchErrors(await context.newPage());
  const signIn = async (pin = '1111') => { await pos.locator('#posStaffModal.show').waitFor(); await pos.locator('#posStaffPin').fill(pin); await pos.locator('#posStaffPin').press('Enter'); };
  await pos.goto(`${base}/pos.html`);
  await signIn();
  await pos.locator('#posStaffModal:not(.show)').waitFor({ state: 'attached' });
  assert.equal(await stateOf(11), 'working');
  await pos.locator('#attendanceBtn').waitFor();
  await pos.reload();
  await pos.locator('#attendanceBtn').waitFor();
  assert.equal(await pos.locator('#posStaffModal.show').count(), 0, 'a refresh while working needs no PIN');

  // ---- Colleague starts without changing the operator ----
  await pos.locator('#attendanceBtn').click();
  await pos.locator('.att-dialog select').selectOption('Blair Test');
  await pos.locator('.att-dialog .att-pin').fill('1234');
  await pos.getByRole('button', { name: 'Start work' }).click();
  await pos.getByText('Incorrect staff PIN').waitFor();
  await pos.locator('.att-dialog .att-pin').first().fill('2222');
  await pos.getByRole('button', { name: 'Start work' }).click();
  await pos.locator('.att-row', { hasText: 'Blair Test' }).getByText('Working').waitFor();
  await shot(pos, 'pos-team.png');
  assert.equal(await pos.evaluate(() => state.selectedStaffName), 'Alex Test');
  await pos.getByRole('button', { name: 'My hours' }).click();
  await pos.getByText('Published roster').waitFor();
  await shot(pos, 'pos-hours.png');
  await pos.locator('.att-dialog [data-close]').click();

  // ---- Midbreak locks, survives refresh and Escape, ends with the right PIN ----
  await pos.locator('#staffLogoutBtn').click();
  await pos.getByRole('button', { name: /^Midbreak/ }).waitFor();
  await shot(pos, 'pos-exit.png');
  await pos.getByRole('button', { name: /^Midbreak/ }).click();
  await pos.locator('.att-lock[open]').waitFor();
  assert.equal(await stateOf(11), 'break');
  await pos.keyboard.press('Escape'); await pos.keyboard.press('Escape');
  await pos.reload();
  await pos.locator('.att-lock[open]').waitFor();
  await shot(pos, 'pos-break.png');
  await pos.locator('.att-lock .att-pin').fill('0000');
  await pos.locator('.att-lock').getByText('Incorrect staff PIN').waitFor();
  await pos.locator('.att-lock .att-pin').fill('1111');
  await pos.locator('.att-lock:not([open])').waitFor({ state: 'attached' });
  assert.equal(await stateOf(11), 'working');

  // ---- Service outage: selling continues, staff are told ----
  attendanceDown = true;
  await pos.locator('#staffLogoutBtn').click();
  await pos.getByText('Time not recorded').waitFor();
  attendanceDown = false;
  await pos.getByRole('button', { name: 'Try again' }).click();
  await pos.locator('.att-dialog').getByRole('button', { name: /^Cancel/ }).click();

  // ---- Close shift is prefilled, then finish work ----
  await db.exec(`update public.attendance_records set clock_in = greatest(clock_in - interval '3 hours', (work_date + time '00:01') at time zone 'Australia/Brisbane')`);
  await pos.locator('#endShiftBtn').click();
  const frame = pos.frameLocator('.close-shift-host iframe');
  const rows = frame.locator('.row[data-name=times]');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(await rows.nth(0).locator('select').inputValue(), 'Alex Test');
  assert.match(await rows.nth(0).locator('[data-picker=Start]').inputValue(), /^\d\d:\d\d$/);
  await frame.getByText('Still working').waitFor();
  await rows.nth(0).scrollIntoViewIfNeeded(); await shot(pos, 'pos-close.png');
  await pos.evaluate(async () => { await window.techm8Close.submit({ version: 'v1' }); window.techm8Close.exit(); });
  assert.equal(closed.action, 'submit');
  await pos.getByText('Still recorded as working: Blair Test.').waitFor();
  await shot(pos, 'pos-after-close.png');
  await pos.getByRole('button', { name: /^Finish work/ }).click();
  await pos.getByRole('heading', { name: 'Work finished' }).waitFor();
  assert.equal(await stateOf(11), 'ended');
  await pos.getByRole('button', { name: 'Done' }).click();
  await pos.waitForURL('**/index.html');

  // ---- Coming back the same day asks first ----
  await pos.evaluate(() => { for (const s of [localStorage, sessionStorage]) s.setItem('techm8_staff_session_token', 'staff-11'); });
  shift = { ...openShift, id: 'S2' };
  await pos.goto(`${base}/pos.html`);
  await signIn();
  await pos.getByRole('heading', { name: 'Continue working?' }).waitFor();
  await pos.getByRole('button', { name: /^Do not record/ }).click();
  await pos.locator('#posStaffModal:not(.show)').waitFor({ state: 'attached' });
  assert.equal(await stateOf(11), 'ended');

  // ---- An outage in a store that does not record work times changes nothing ----
  attendanceDown = true;
  await pos.evaluate(() => localStorage.removeItem('techm8_attendance_stores'));
  await pos.locator('#staffLogoutBtn').click();
  await pos.waitForURL('**/index.html');
  attendanceDown = false;

  // ---- Yesterday's missing finish, admin correction, lock rules ----
  await db.exec(`update public.attendance_stores set enabled_on = enabled_on - 30; update public.attendance_settings set cycle_anchor = date_trunc('week', public.attendance_today())::date - 7;
    insert into public.attendance_records(staff_id,store_id,work_date,clock_in) select 12,103,public.attendance_today()-1,(public.attendance_today()-1+time '09:07') at time zone 'Australia/Brisbane'`);
  await admin.reload();
  await admin.locator('[data-tab=timesheet]').click();
  await admin.getByRole('button', { name: /Blair Test/ }).click();
  await admin.getByText('No finish time').waitFor();
  await shot(admin, 'admin-timesheet.png');
  assert.equal(await admin.locator('[data-lock]').isDisabled(), true);
  await admin.locator('tr', { hasText: 'No finish time' }).last().getByRole('button', { name: 'Edit' }).click();
  await admin.locator('dialog [name=clock_out]').fill('17:00');
  await admin.locator('dialog [data-add-break]').click();
  await admin.locator('dialog [data-break] input').nth(0).fill('12:00'); await admin.locator('dialog [data-break] input').nth(1).fill('12:30');
  await admin.locator('dialog [name=reason]').fill('Forgot to finish');
  await shot(admin, 'admin-edit.png');
  await admin.locator('dialog [type=submit]').click();
  await admin.locator('dialog:not([open])').waitFor({ state: 'attached' });
  await admin.getByText('7h 23m').first().waitFor();
  const download = admin.waitForEvent('download');
  await admin.locator('[data-export]').click();
  assert.match(fs.readFileSync(await (await download).path(), 'utf8'), /"Blair Test".*"09:07","17:00","30","7\.38"/);
  await admin.locator('[data-tab=settings]').click();
  await admin.locator('[data-approve]').click();
  await admin.locator('dialog [name=label]').fill('Front counter');
  await admin.locator('dialog [type=submit]').click();
  await admin.getByText('Approved', { exact: true }).waitFor();
  await admin.getByText('Forgot to finish').waitFor();
  await shot(admin, 'admin-settings.png');

  assert.deepEqual(errors, []);
  console.log('Attendance browser flow passed');
} catch (error) {
  // Show where the pages stood; a bare timeout says little.
  for (const context of browser.contexts()) for (const page of context.pages()) {
    console.error(page.url(), await page.evaluate(() => [...document.querySelectorAll('dialog[open], .modal-backdrop.show')].map(x => x.innerText.slice(0, 400)).join(' || ')).catch(() => ''));
    await shot(page, `failed-${page.url().includes('pos') ? 'pos' : 'admin'}.png`);
  }
  console.error(errors.join('\n'));
  throw error;
} finally {
  await browser.close();
  server.close();
}
