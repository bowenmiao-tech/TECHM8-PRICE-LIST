'use strict';
// PIN attendance for POS. The server decides which stores use it; elsewhere every
// call here is a no-op. Relies on pos.html globals (state, storeById, openStaffModal...).
window.Techm8Attendance = (() => {
  const DEVICE_KEY = 'techm8_attendance_device', LOCK_KEY = 'techm8_attendance_lock', STORES_KEY = 'techm8_attendance_stores';
  let current = null, currentKey = '', busy = 0, failed = false, skipped = '', lockTimer = 0, lockInfo = null, lastRefresh = 0, dismiss = null, loginRun = null;
  const rosterChanged = () => tracked() && current.me.roster_changed;
  let teamButton, banner, dialog, lockDialog;

  const auth = () => window.Techm8StaffAuth;
  const testing = () => window.Techm8DemoSandbox || localDashboardTestMode || localTransferTestMode || localCatalogTestMode;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clock = at => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Australia/Brisbane' }).format(new Date(at));
  const hm = minutes => `${minutes < 0 ? '−' : ''}${Math.floor(Math.abs(minutes) / 60)}h ${String(Math.abs(minutes) % 60).padStart(2, '0')}m`;
  const here = () => ({ store_code: storeById(state.storeId).dbCode, staff_name: state.selectedStaffName });
  const keyOf = scope => `${scope.store_code}|${scope.staff_name}|${brisbaneDateIso()}`;

  function deviceToken() {
    let token = localStorage.getItem(DEVICE_KEY);
    if (!token) localStorage.setItem(DEVICE_KEY, token = crypto.randomUUID() + crypto.randomUUID());
    return token;
  }

  // Remembered so an outage never shows work-time warnings in stores that do not use them.
  const knownStores = () => { try { return JSON.parse(localStorage.getItem(STORES_KEY) || '[]'); } catch { return []; } };
  function rememberStore(code, enabled) {
    const others = knownStores().filter(item => item !== code);
    localStorage.setItem(STORES_KEY, JSON.stringify(enabled ? [...others, code] : others));
  }

  async function call(scope, action, values = {}) {
    const result = await auth().callRpc('pos_attendance', { session_token: auth().getToken(), payload: { ...scope, ...values, action, device_token: deviceToken() } });
    if (typeof result.enabled === 'boolean') rememberStore(scope.store_code, result.enabled);
    if (result.me) { current = result; currentKey = keyOf(scope); lastRefresh = Date.now(); }
    else if (result.enabled === false) { current = null; currentKey = keyOf(scope); lastRefresh = Date.now(); }
    paint();
    return result;
  }

  const tracked = () => Boolean(current && !current.exempt && currentKey === keyOf(here()));

  function paint() {
    if (!teamButton) return;
    teamButton.hidden = !tracked();
    teamButton.classList.toggle('att-new', Boolean(rosterChanged()));
    teamButton.title = rosterChanged() ? 'Work times: your roster changed' : 'Work times';
    teamButton.setAttribute('aria-label', teamButton.title);
    banner.hidden = !(failed && state.selectedStaffName);
  }

  function setup() {
    if (dialog) return;
    const style = document.createElement('style');
    style.textContent = `.att-dialog{width:min(460px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;border:0;border-radius:16px;padding:22px;color:#10202d;box-shadow:0 24px 70px #10202d66}
.att-dialog::backdrop{background:#10202d99}.att-dialog h2{margin:0 0 4px;font-size:20px}.att-dialog p{margin:0 0 14px;color:#52636f}.att-dialog button{min-height:46px;padding:0 16px;border:1px solid #c9d6dc;border-radius:10px;background:#fff;color:inherit;font:inherit;font-weight:650;cursor:pointer}
.att-dialog button.primary{background:#07806a;border-color:#07806a;color:#fff}.att-dialog button:disabled{opacity:.5}.att-dialog :focus-visible{outline:3px solid #8fd0bf;outline-offset:1px}.att-stack{display:grid;gap:10px}.att-stack button{text-align:left}.att-stack small{display:block;font-weight:500;opacity:.8}
.att-row{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px solid #e6edf0}.att-row span:last-child{text-align:right}.att-error{color:#b93a2e;font-weight:650;min-height:20px;margin:8px 0}.att-dialog input,.att-dialog select{width:100%;min-height:46px;padding:0 12px;border:1px solid #c4d1d7;border-radius:10px;background:#fff;color:inherit;font:inherit;font-size:16px}
.att-dialog label{display:grid;gap:6px;font-weight:600}.att-dialog input.att-pin{text-align:center;font-size:26px;letter-spacing:.4em}.att-foot{display:flex;gap:8px;justify-content:space-between;margin-top:14px}
.att-lock{width:100vw;height:100vh;max-width:none;max-height:none;border-radius:0;background:#0b3b33;color:#fff;padding:24px}.att-lock[open]{display:grid;place-items:center}.att-lock form{width:min(360px,100%);display:grid;gap:14px;text-align:center}.att-lock p{color:#cfe3dd;margin:0}.att-lock .att-timer{font-size:64px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.1}.att-lock input{color:#10202d}.att-lock .att-error{color:#ffc9c2;margin:0}.att-lock button.primary{background:#fff;color:#0b3b33;border-color:#fff}.att-lock button.quiet{background:none;color:#fff;border-color:#5f8d83}
.att-new{position:relative}.att-new::after{content:'';position:absolute;top:7px;right:7px;width:11px;height:11px;border-radius:50%;background:#d9402f;border:2px solid #fff}.att-banner{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:9000;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:10px;background:#fff4dc;color:#5e3d00;box-shadow:0 8px 30px #10202d44;font-weight:600}.att-banner[hidden]{display:none}.att-banner button{min-height:36px;padding:0 12px;border:1px solid #c79a42;border-radius:8px;background:#fff;font:inherit;cursor:pointer}`;
    document.head.append(style);
    dialog = document.createElement('dialog'); dialog.className = 'att-dialog';
    lockDialog = document.createElement('dialog'); lockDialog.className = 'att-dialog att-lock';
    banner = document.createElement('div'); banner.className = 'att-banner'; banner.hidden = true; banner.setAttribute('role', 'alert');
    banner.innerHTML = '<span>Your work time was not recorded.</span><button type="button">Enter PIN again</button>';
    banner.querySelector('button').onclick = () => { failed = false; paint(); openStaffModal({ canCancel: true }); };
    teamButton = document.createElement('button');
    teamButton.id = 'attendanceBtn'; teamButton.type = 'button'; teamButton.className = 'rail-button'; teamButton.title = 'Work times'; teamButton.setAttribute('aria-label', 'Work times'); teamButton.hidden = true;
    teamButton.innerHTML = '<i class="bi bi-clock-history"></i>';
    teamButton.onclick = openTeam;
    els.switchUserBtn.before(teamButton);
    document.body.append(dialog, lockDialog, banner);
    lockDialog.addEventListener('cancel', event => event.preventDefault());
    // Chrome may still close a dialog on a repeated Escape; the lock must stay.
    lockDialog.addEventListener('close', () => { if (lockInfo) lockDialog.showModal(); });
    // Barcode scanners and shortcuts must not reach the POS behind the lock.
    ['keydown', 'keypress', 'keyup'].forEach(type => window.addEventListener(type, event => {
      if (!lockInfo) return;
      if (event.key === 'Escape' || !lockDialog.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true));
    window.addEventListener('storage', event => {
      if (event.key !== LOCK_KEY) return;
      const saved = readLock();
      if (saved) lock(saved); else if (lockInfo) location.reload();
    });
    setInterval(watch, 2000);
  }

  // Shows a choice and resolves with the pressed button's value ('' when dismissed).
  function ask(title, text, choices, extra = '') {
    if (dismiss) dismiss();
    dialog.innerHTML = `<h2>${esc(title)}</h2><p>${text}</p>${extra}<div class="att-stack">${choices.map(([value, label, note, primary]) => `<button type="button" value="${value}" class="${primary ? 'primary' : ''}">${esc(label)}${note ? `<small>${esc(note)}</small>` : ''}</button>`).join('')}</div>`;
    return new Promise(resolve => {
      const done = value => { dismiss = null; dialog.oncancel = null; if (dialog.open) dialog.close(); resolve(value); };
      // The close event arrives late and would answer the next question, so listen for Escape instead.
      dialog.oncancel = event => { event.preventDefault(); done(''); };
      dismiss = () => done('');
      dialog.querySelectorAll('button').forEach(button => { button.onclick = () => done(button.value); });
      if (!dialog.open) dialog.showModal();
    });
  }

  // Enters work, ends a break, or asks before resuming or moving store.
  async function arrive(scope, values) {
    let result = await call(scope, 'arrive', values);
    if (result.needs_confirm) {
      const resume = result.needs_confirm === 'resume';
      const answer = await ask(resume ? 'Continue working?' : 'Move to this store?',
        resume ? `${esc(result.staff_name)} finished work at ${clock(result.clock_out)} today.` : `${esc(result.staff_name)} is still working at ${esc(result.other_store)}.`,
        resume ? [['yes', 'Continue working', 'The time away is unpaid.', true], ['no', 'Do not record work', '']]
          : [['yes', 'Move here now', `Finishes work at ${result.other_store}.`, true], ['no', 'Stay at the other store', '']]);
      if (answer !== 'yes') return { ...result, declined: true };
      result = await call(scope, 'arrive', { ...values, confirm: result.needs_confirm });
    }
    return result;
  }

  // Called by the staff login once the PIN is known to be right. Never blocks selling.
  // A second Enter while the first is still running joins it instead of asking twice.
  function login(...values) {
    if (!loginRun) loginRun = recordLogin(...values).finally(() => { loginRun = null; });
    return loginRun;
  }

  async function recordLogin(staffName, storeId, pin) {
    if (testing()) return;
    setup();
    const scope = { store_code: storeById(storeId).dbCode, staff_name: staffName };
    busy += 1;
    try {
      const result = await arrive(scope, { pin });
      if (result.ok === false) throw new Error(result.message);
      failed = false;
      skipped = result.declined ? keyOf(scope) : '';
      if (result.event === 'clock_in') showToast(`${staffName} started work at ${clock(result.now)}.${result.me.late_minutes ? ` Late ${result.me.late_minutes} minutes.` : ''}${rosterChanged() ? ' Your roster changed: open Work times.' : ''}`);
      if (result.event === 'break_end') showToast(`Welcome back. Break: ${result.me.break_minutes} minutes today.`);
      if (result.event === 'resume') showToast('Work resumed.');
    } catch (error) {
      console.error(error);
      failed = knownStores().includes(scope.store_code);
    } finally {
      busy -= 1;
      paint();
    }
  }

  const needsPin = () => tracked() && ['none', 'ended'].includes(current.me.state) && skipped !== currentKey;

  // At page load: true when today's PIN is still required.
  async function start() {
    if (testing()) return false;
    setup();
    const saved = readLock();
    if (saved) lock(saved);
    busy += 1;
    try {
      await call(here(), 'status');
      if (tracked() && current.me.state === 'break') lock({ ...here(), since: current.me.on_break_since });
      else if (lockInfo) unlock();
      return needsPin();
    } catch (error) {
      console.error(error);
      return false;
    } finally { busy -= 1; }
  }

  async function watch() {
    paint();
    if (busy || lockInfo || document.hidden || !state.selectedStaffName || !auth().getToken()) return;
    const changed = currentKey !== keyOf(here());
    if (!changed && Date.now() - lastRefresh < 120000) return;
    busy += 1;
    try {
      const scope = here();
      lastRefresh = Date.now();
      await call(scope, 'status');
      if (currentKey !== keyOf(here())) return;
      if (tracked() && current.me.state === 'break') lock({ ...scope, since: current.me.on_break_since });
      else if (needsPin()) {
        if (failed || document.querySelector('.modal-backdrop.show, dialog[open], .close-shift-host')) { failed = true; paint(); }
        else openStaffModal({ canCancel: false });
      } else { failed = false; paint(); }
    } catch (error) {
      console.error(error);
      currentKey = keyOf(here());
    } finally { busy -= 1; }
  }

  function readLock() {
    try {
      const saved = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
      return saved && saved.since && brisbaneDateIso(new Date(saved.since)) === brisbaneDateIso() && saved.staff_name === state.selectedStaffName ? saved : null;
    } catch { return null; }
  }

  function lock(info) {
    if (lockInfo) return;
    lockInfo = info;
    localStorage.setItem(LOCK_KEY, JSON.stringify(info));
    if (dismiss) dismiss(); else if (dialog.open) dialog.close();
    lockDialog.innerHTML = `<form><h2>${esc(info.staff_name)} is on midbreak</h2><div class="att-timer" role="timer"></div><p>Started at ${clock(info.since)}</p>
      <label>Enter your PIN to return<input class="att-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" pattern="[0-9]{4}" required></label>
      <div class="att-error" role="alert"></div><button class="primary" type="submit" style="text-align:center">Back to work</button><button class="quiet" type="button">Another staff member</button></form>`;
    const tick = () => {
      const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(info.since)) / 1000)), h = Math.floor(seconds / 3600);
      lockDialog.querySelector('.att-timer').textContent = `${h ? `${h}:` : ''}${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    };
    tick(); clearInterval(lockTimer); lockTimer = setInterval(tick, 1000);
    const form = lockDialog.querySelector('form'), input = form.querySelector('input'), error = form.querySelector('.att-error');
    input.oninput = () => { input.value = input.value.replace(/\D/g, ''); if (input.value.length === 4) form.requestSubmit(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (form.inert) return;
      form.inert = true; error.textContent = '';
      const scope = { store_code: info.store_code, staff_name: info.staff_name };
      try {
        let result = await call(scope, 'arrive', { pin: input.value });
        // An admin or a colleague's screen may already have finished this person.
        if (result.needs_confirm) result = await call(scope, 'arrive', { pin: input.value, confirm: result.needs_confirm });
        if (result.ok === false) throw new Error(result.message);
        unlock();
        showToast(`Welcome back. Break: ${result.me.break_minutes} minutes today.`);
      } catch (problem) { error.textContent = problem.message; }
      finally { form.inert = false; input.value = ''; if (lockInfo) input.focus(); }
    };
    form.querySelector('.quiet').onclick = () => signOut();
    if (!lockDialog.open) lockDialog.showModal();
    input.focus();
  }

  function unlock() {
    lockInfo = null;
    clearInterval(lockTimer);
    localStorage.removeItem(LOCK_KEY);
    if (lockDialog.open) lockDialog.close();
  }

  // The break keeps running on the server, so a colleague can sign in with their own account.
  async function signOut() {
    localStorage.removeItem(LOCK_KEY);
    clearVerifiedStaffContext();
    clearActiveShiftCache();
    state.selectedStaffName = '';
    await auth().logout({ redirectTo: './index.html' });
  }

  async function finish(scope) {
    const result = await call(scope, 'clock_out');
    await ask('Work finished', `${esc(scope.staff_name)}: ${clock(result.me.clock_in)} – ${clock(result.me.clock_out)}, midbreak ${result.me.break_minutes} minutes.<br><strong>${hm(result.me.worked_minutes)}</strong> recorded today.`, [['', 'Done', '', true]]);
    await signOut();
  }

  // Log out button. Returns true when attendance handled it.
  async function exit() {
    if (testing() || !state.selectedStaffName) return false;
    setup();
    const scope = here();
    busy += 1;
    try {
      for (;;) {
        try {
          await call(scope, 'status');
          if (!tracked() || current.me.state !== 'working') return false;
          const last = !current.team.some(item => item.state === 'working');
          const shift = readActiveShift();
          const closeFirst = last && shift && shift.status === 'open';
          const answer = await ask('Leaving POS?', `${esc(scope.staff_name)} started at ${clock(current.me.clock_in)}.${closeFirst ? '<br><strong>You are the last person here and the store shift is still open.</strong>' : ''}`, [
            ...(closeFirst ? [['close', 'Close store shift first', 'Count cash and send the daily report.', true]] : []),
            ['break', 'Midbreak', 'Locks this screen and starts the timer.', !closeFirst], ['finish', 'Finish work', 'Records your finish time and logs out.'],
            ['switch', 'Switch user', 'You keep working. Only the POS account logs out.'], ['', 'Cancel', '']]);
          if (answer === 'close') openDailyClose();
          if (answer === 'break') { const result = await call(scope, 'break_start'); lock({ ...scope, since: result.me.on_break_since }); }
          if (answer === 'finish') await finish(scope);
          if (answer === 'switch') await signOut();
          return true;
        } catch (error) {
          console.error(error);
          if (!knownStores().includes(scope.store_code)) return false;
          const answer = await ask('Time not recorded', esc(error.message || 'The attendance service could not be reached.'), [['retry', 'Try again', '', true], ['logout', 'Log out without recording', 'Tell your manager your finish time.'], ['', 'Cancel', '']]);
          if (answer === 'logout') await signOut();
          if (answer !== 'retry') return true;
        }
      }
    } finally { busy -= 1; }
  }

  // After the store shift is closed, offer to finish work in the same step.
  async function afterClose(staffName) {
    if (testing()) return;
    setup();
    const scope = { store_code: storeById(state.storeId).dbCode, staff_name: staffName };
    busy += 1;
    try {
      const result = await call(scope, 'status');
      if (!result.me || result.exempt || result.me.state !== 'working') return;
      const open = result.team.filter(item => ['working', 'break'].includes(item.state)).map(item => item.name);
      const answer = await ask('Store closed', open.length ? `<strong>Still recorded as working: ${esc(open.join(', '))}.</strong> Ask them to finish with their PIN in Work times.` : 'Everyone else has finished.',
        [['finish', 'Finish work', 'Records your finish time and logs out.', !open.length], ['', 'Keep working', '']]);
      if (answer === 'finish') await finish(scope);
    } catch (error) {
      console.error(error);
      if (knownStores().includes(scope.store_code)) showToast('Finish time was not recorded. Use Log out to try again.');
    } finally { busy -= 1; }
  }

  async function timesheet() {
    if (testing()) return null;
    try { const result = await call(here(), 'status'); return result.enabled ? result.timesheet : null; }
    catch (error) { console.error(error); return null; }
  }

  const STATES = { none: 'Not started', working: 'Working', break: 'On midbreak', ended: 'Finished' };

  async function openTeam() {
    const scope = here();
    const draw = (message = '') => {
      const list = [current.me, ...current.team];
      dialog.innerHTML = `<h2>Work times today</h2><p>Colleagues can start, take a break or finish here without changing the current user.</p>
        ${list.map((item, i) => `<div class="att-row"><span>${esc(item.name)}${i ? '' : ' (you)'}</span><span>${STATES[item.state]}</span></div>`).join('')}
        <form style="display:grid;gap:10px;margin-top:16px"><label>Colleague<select required><option value="">Choose…</option>${current.team.map(item => `<option>${esc(item.name)}</option>`).join('')}</select></label>
        <label>Their PIN<input class="att-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" pattern="[0-9]{4}" required></label><div class="att-stack" style="grid-template-columns:1fr 1fr" data-actions></div></form>
        <div class="att-error" role="alert">${esc(message)}</div><div class="att-foot"><button type="button" data-hours class="${rosterChanged() ? 'primary' : ''}">${rosterChanged() ? 'See my new roster' : 'My roster and hours'}</button><button type="button" data-close>Close</button></div>`;
      const form = dialog.querySelector('form'), select = form.querySelector('select'), actions = form.querySelector('[data-actions]');
      select.onchange = () => {
        const who = current.team.find(item => item.name === select.value);
        const options = !who ? [] : { none: [['arrive', 'Start work']], working: [['break_start', 'Midbreak'], ['clock_out', 'Finish work']], break: [['arrive', 'Back to work'], ['clock_out', 'Finish work']], ended: [['arrive', 'Continue working']] }[who.state];
        actions.innerHTML = options.map(([value, label], i) => `<button type="submit" value="${value}" class="${i ? '' : 'primary'}" style="text-align:center">${label}</button>`).join('');
      };
      form.onsubmit = async event => {
        event.preventDefault();
        const action = event.submitter?.value || actions.querySelector('button')?.value;
        if (!action || form.inert) return;
        const name = select.value, values = { target_name: name, pin: form.querySelector('input').value };
        form.inert = true; busy += 1;
        try {
          const result = action === 'arrive' ? await arrive(scope, values) : await call(scope, action, values);
          if (result.ok === false) throw new Error(result.message);
          draw();
          if (!dialog.open) dialog.showModal();
          if (!result.declined) showToast(`${name}: ${STATES[result.target.state].toLowerCase()}.`);
        } catch (error) { form.inert = false; form.querySelector('input').value = ''; dialog.querySelector('.att-error').textContent = error.message; }
        finally { busy -= 1; }
      };
      dialog.querySelector('[data-close]').onclick = () => dialog.close();
      dialog.querySelector('[data-hours]').onclick = () => openHours(0);
    };
    draw();
    if (!dialog.open) dialog.showModal();
    try { await call(scope, 'status'); if (dialog.open && dialog.querySelector('select')?.value === '') draw(); } catch (error) { console.error(error); }
  }

  async function openHours(offset) {
    dialog.innerHTML = '<h2>My roster and hours</h2><p>Loading…</p><div class="att-foot"><button type="button" onclick="this.closest(\'dialog\').close()">Close</button></div>';
    if (!dialog.open) dialog.showModal();
    let result;
    try { result = await call(here(), 'my_hours', { offset }); }
    catch (error) { dialog.querySelector('p').textContent = error.message; return; }
    offset = result.offset ?? offset;
    const other = result.unread_offsets?.[0];
    if (current?.me) current.me.roster_changed = other != null;
    paint();
    const day = iso => new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
    const end = new Date(Date.parse(result.start + 'T00:00:00Z') + 13 * 864e5).toISOString().slice(0, 10), s = result.summary;
    const days = [...new Set([...result.shifts, ...result.records, ...result.leave].map(item => item.work_date))].sort();
    dialog.innerHTML = `<h2>My roster and hours</h2><p><a href="./my-roster.html" target="_blank" rel="noopener">Confirm shifts, availability and requests ↗</a></p><p>${day(result.start)} – ${day(end)}</p>
      ${other == null ? '' : `<button type="button" data-offset="${other}">View another roster change →</button>`}
      <div class="att-row"><strong>Worked</strong><strong>${hm(s.actual)}</strong></div>${s.leave ? `<div class="att-row"><span>Paid leave</span><span>${hm(s.leave)}</span></div>` : ''}
      <div class="att-row"><span>Published roster</span><span>${hm(s.rostered)}</span></div>${s.target === null ? '' : `<div class="att-row"><span>Target</span><span>${hm(s.target)}</span></div>`}
      ${s.late_count ? `<div class="att-row"><span>Late</span><span>${s.late_count}× · ${s.late_minutes} minutes</span></div>` : ''}<h3 style="margin:18px 0 0;font-size:16px">Days</h3>
      ${days.map(date => `<div class="att-row"><span>${day(date)}</span><span>${[...result.shifts.filter(x => x.work_date === date).map(x => `Roster ${x.start}–${x.end} · ${esc(x.store)}${x.note ? `<br>${esc(x.note)}` : ''}`),
        ...result.records.filter(x => x.work_date === date).map(x => `<strong>${clock(x.clock_in)}–${x.clock_out ? clock(x.clock_out) : date === result.today ? 'now' : 'no finish time'}</strong>${x.worked_minutes === null ? '' : ` · ${hm(x.worked_minutes)}`}${x.break_minutes ? ` · break ${x.break_minutes}m` : ''}`),
        ...result.leave.filter(x => x.work_date === date).map(x => `${x.type === 'unpaid' ? 'Unpaid leave' : 'Leave'} ${hm(x.minutes)}`)].join('<br>')}</span></div>`).join('') || '<p style="margin-top:10px">No published roster or hours yet.</p>'}
      <div class="att-foot"><button type="button" data-offset="${offset - 1}" ${offset <= -26 ? 'disabled' : ''}>← Previous</button><button type="button" data-offset="${offset + 1}" ${offset >= (result.last_offset ?? 1) ? 'disabled' : ''}>Next →</button><button type="button" data-close>Close</button></div>`;
    dialog.querySelectorAll('[data-offset]').forEach(button => { button.onclick = () => openHours(Number(button.dataset.offset)); });
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
  }

  return { login, start, exit, afterClose, timesheet };
})();
