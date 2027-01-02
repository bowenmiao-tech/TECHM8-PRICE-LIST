'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LEAVE = { annual: 'Annual leave', personal: 'Sick / personal', public_holiday: 'Public holiday', unpaid: 'Unpaid leave' };
  const FLAGS = { missing_out: ['No finish time', 'bad'], device: ['New computer', 'bad'], late: ['Late', 'warn'], early_leave: ['Left early', 'warn'],
    early_arrival: ['Early start', 'warn'], late_finish: ['Finished late', ''], long_break: ['Long break', 'warn'], no_break: ['No break', 'warn'], unrostered: ['No roster', ''] };
  let data, tab = 'roster', week = 0, preferredShop = null, date = null, openStaff = new Set(), loadNumber = 0;

  // Dates are plain YYYY-MM-DD strings; UTC arithmetic keeps them independent of the browser time zone.
  const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const dayText = (iso, options = { weekday: 'short', day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat('en-AU', { ...options, timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
  const clock = at => at ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Australia/Brisbane' }).format(new Date(at)) : '';
  const hm = minutes => { const m = Math.abs(minutes || 0); return `${minutes < 0 ? '−' : ''}${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`; };
  const mins = time => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  const net = shift => mins(shift.end) - mins(shift.start) - shift.break_minutes;
  const store = id => data.stores.find(item => item.id === id) || { name: 'Unknown store', code: '' };
  const person = id => data.staff.find(item => item.id === id) || { name: 'Former staff' };
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const hoursOn = (id, day) => closed(id,day) ? null : store(id).hours?.[new Date(day + 'T00:00:00Z').getUTCDay() || 7];
  const weekStart = () => addDays(data.start, week * 7);
  const toast = text => { $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => $('toast').classList.remove('show'), 3000); };
  const rpc = payload => window.Techm8StaffAuth.callRpc('admin_attendance', { session_token: window.Techm8StaffAuth.getToken(), payload });

  // A publish targets just its recipients. The separate retry button covers all pending changes.
  async function emailRoster(staffIds) {
    const response = await fetch(`${window.TECHM8_SUPABASE.url}/functions/v1/attendance-roster-email`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-session': window.Techm8StaffAuth.getToken() }, body: JSON.stringify({ staff_ids: staffIds }) }).catch(() => null);
    const result = await response?.json().catch(() => null);
    if (!response?.ok || !result?.ok) throw new Error(result?.message || 'The roster emails could not be sent. Try again.');
    if (result.failed.length) throw new Error(`No email reached ${result.failed.join(', ')}. Try again.`);
    return result.sent.length;
  }

  async function load() {
    const number = ++loadNumber;
    $('view').inert = true;
    $('view').setAttribute('aria-busy', 'true');
    try {
      const next = await rpc({ action: 'load', date });
      if (number !== loadNumber) return;
      if (!next?.ok || !next.stores?.length) throw new Error('No active stores available.');
      if (date === null) week = next.today >= addDays(next.start, 7) ? 1 : 0;
      data = next;
      alertsView(data.alerts);
      requestBadge(data.requests.filter(r=>r.status==='pending').length);
      date = data.start;
      if (!data.stores.some(item => item.id === preferredShop)) preferredShop = null;
      $('loadError').hidden = true;
      render();
    } catch (error) {
      if (number !== loadNumber) return;
      $('loadError').textContent = `Schedule could not be loaded. ${error.message}`;
      $('loadError').hidden = false;
      data = null;
      $('periodLabel').textContent = '';
      $('view').innerHTML = '<button class="btn" type="button" data-retry>Try again</button>';
    } finally {
      if (number === loadNumber) {
        $('view').inert = false;
        $('view').removeAttribute('aria-busy');
      }
    }
  }

  function render() {
    const scroll = $('view').querySelector('.roster')?.parentElement.scrollLeft || 0;
    $('periodLabel').textContent = `${dayText(data.start)} – ${dayText(addDays(data.start, 13), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}${data.locked_at ? ' · Locked' : ''}`;
    document.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.tab === tab)));
    $('view').className = '';
    $('view').innerHTML = { roster: rosterView, overview, requests:requestView, timesheet: timesheetView, settings: settingsView }[tab]();
    if (scroll && tab === 'roster') $('view').querySelector('.roster').parentElement.scrollLeft = scroll;
  }

  function targetText(summary) {
    if (summary.target === null) return `<strong>${hm(summary.projected)}</strong><div class="small muted">No target</div>`;
    const gap = summary.difference;
    return `<strong>${hm(summary.projected)}</strong> <span class="muted">/ ${hm(summary.target)}</span><div class="small ${gap > 0 ? 'over' : 'muted'}">${gap === 0 ? 'On target' : gap > 0 ? `${hm(gap)} over` : `${hm(-gap)} to go`}</div>`;
  }

  // Opening-hour gaps are a planning aid. Break times are unknown until staff clock them.
  function coverage(storeId,day) {
    const hours = hoursOn(storeId, day);
    const shifts = data.shifts.filter(s => s.store_id === storeId && s.work_date === day)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (!hours) return shifts.length ? 'Closed day shift' : '';
    const gaps = [];
    let cursor = hours.open;
    for (const shift of shifts) {
      if (shift.start >= hours.close || shift.end <= cursor) continue;
      if (shift.start > cursor) gaps.push(cursor + '–' + shift.start);
      cursor = shift.end;
    }
    if (cursor < hours.close) gaps.push(cursor + '–' + hours.close);
    if (shifts.some(s => data.leave.some(l => l.staff_id === s.staff_id && l.work_date === day))) gaps.push('Check leave');
    return shifts.length ? gaps.join(' · ') : 'No staff';
  }

  const responseFor = s => data.responses[s.id] || 'Pending';
  const blocked = (id, day) => data.blocks.filter(b => b.staff_id === id && b.work_date === day);
  const timeAt = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const closed = (id, day) => data.closures.some(c => c.store_id === id && c.work_date === day);
  const weeklyDays = () => Array.from({ length: 7 }, (_, i) => addDays(weekStart(), i));
  const shiftLabel = s => `${person(s.staff_id).name} · ${store(s.store_id).name} · ${dayText(s.work_date)} · ${s.start}–${s.end}`;
  const allShifts = () => [...data.nearby, ...data.shifts];
  const atMinute = (day, time) => Date.parse(day + 'T00:00:00Z') / 60000 + mins(time);
  const sameDay = (s, day, id) => s.work_date === day && s.store_id === id;
  function gapRanges(shop, day, shifts) {
    const hours = hoursOn(shop, day);
    if (!hours) return [];
    const gaps = [];
    let cursor = hours.open;
    for (const s of shifts.filter(s => sameDay(s, day, shop)).sort((a,b) => a.start.localeCompare(b.start))) {
      if (s.start >= hours.close || s.end <= cursor) continue;
      if (s.start > cursor) gaps.push([cursor,s.start]);
      cursor = s.end;
    }
    if (cursor < hours.close) gaps.push([cursor,hours.close]);
    return gaps;
  }

  function checks(shift, list) {
    const { staff_id:id, work_date:day, start, end, store_id:shop } = shift;
    const rest = list.filter(s => s.staff_id === id && (shift.id == null || s.id !== shift.id));
    const same = rest.filter(s => s.work_date === day);
    const issues = [];
    if (blocked(id,day).some(b => b.starts.slice(0,5) < end && b.ends.slice(0,5) > start)) issues.push('Unavailable');
    if (same.some(s => s.store_id === shop || (s.start < end && s.end > start))) issues.push('Clash');
    if (data.leave.some(l => l.staff_id === id && l.work_date === day)) issues.push('Leave');
    if (data.requests.some(r => r.staff_id === id && r.kind === 'leave' && r.work_date === day && r.status === 'pending')) issues.push('Leave requested');
    const days = new Set(rest.map(s => s.work_date));
    let run = 1;
    for (const step of [-1,1]) for (let i=step; days.has(addDays(day,i)); i+=step) run++;
    if (run > data.rules.days) issues.push(run + ' days in a row');
    if (same.reduce((v,s) => v + net(s), net(shift)) > data.rules.daily * 60) issues.push('Long day');
    for (const s of rest) {
      const gap = Math.max(atMinute(day,start) - atMinute(s.work_date,s.end), atMinute(s.work_date,s.start) - atMinute(day,end));
      if (gap >= 0 && s.store_id !== shop && gap < data.rules.travel) issues.push('Short travel');
      if (day !== s.work_date && gap < data.rules.rest * 60) issues.push('Short rest');
    }
    return [...new Set(issues)];
  }

  // Try the gaps with the fewest eligible people first. Existing shifts never move.
  function propose(ids) {
    const pool = allShifts(), items = [], missing = [];
    const totals = new Map(data.staff.map(p => [p.id, { total:p.summary.projected, week:p.summary.weeks[week].projected }]));
    const gaps = weeklyDays().filter(d => d >= data.today).flatMap(day => ids.flatMap(shop =>
      gapRanges(shop,day,pool).filter(([start]) => day > data.today || start > data.local_clock).map(([start,end]) => ({ store_id:shop, work_date:day, start, end, break_minutes:mins(end)-mins(start)>300 ? 30 : 0 }))));
    const options = gap => data.staff.filter(p => p.active && p.store_ids.includes(gap.store_id)
      && (!p.starts_on || p.starts_on <= gap.work_date) && (!p.ends_on || p.ends_on >= gap.work_date)
      && !checks({ ...gap, staff_id:p.id },pool).length
      && totals.get(p.id).week + net(gap) <= data.settings.week_alert_minutes
      && (p.summary.target === null || totals.get(p.id).total + net(gap) <= p.summary.target))
      .sort((a,b) => {
        const need = p => p.summary.target == null ? 0 : p.summary.target - totals.get(p.id).total;
        return need(b)-need(a) || totals.get(a.id).week-totals.get(b.id).week || a.id-b.id;
      });
    const candidates = gaps.map(g => ({g, choices:options(g).length})).sort((a,b) => a.choices-b.choices);
    for (const {g} of candidates) {
      const [p] = options(g);
      if (!p) { missing.push(g); continue; }
      const entry = {...g, staff_id:p.id};
      items.push(entry);
      pool.push(entry);
      totals.get(p.id).total += net(g);
      totals.get(p.id).week += net(g);
    }
    return {items,missing};
  }
  function previewPlan(ids) {
    const {items, missing} = propose(ids);
    const label = g => `${dayText(g.work_date)} · ${esc(store(g.store_id).name)} · ${g.start}–${g.end}`;
    const {form} = openDialog('Review suggested shifts', `<div>Week of ${dayText(weekStart())} · ${items.length} suggested · ${missing.length} unfilled</div>
      <div class="small muted">One person per uncovered interval. A 30-minute break is suggested for shifts longer than five hours. Check break cover and staff who have not entered availability.</div>
      ${missing.length ? `<div class="notice">Needs manual cover<br>${missing.map(label).join('<br>')}</div>` : ''}
      ${items.map((g,i) => `<label class="check line"><input type="checkbox" name="pick${i}" checked><span><strong>${esc(person(g.staff_id).name)}</strong> · ${hm(net(g))}<br>${label(g)}</span></label>`).join('')}
      ${items.length || missing.length ? '' : 'No future gaps to suggest this week. Review any shifts that have already started manually.'}`,
      values => {
        const selected = items.filter((g,i) => values['pick'+i]);
        if (!selected.length) throw new Error('Select at least one shift.');
        return rpc({action:'plan',week_start:weekStart(),items:selected});
      }, '', 'Save selected drafts');
    form.querySelector('[type=submit]').disabled = !items.length;
  }
  function alertsView(alerts) {
    $('liveAlerts').hidden = !alerts.length;
    $('liveAlerts').textContent = alerts.map(a => `${a.store} · ${a.name} has not clocked in · due ${a.start} (${a.minutes}m ago)`).join('  |  ');
  }
  function overview() {
    const days = weeklyDays(), pool = allShifts();
    const relevant = data.shifts.filter(s => days.includes(s.work_date));
    const published = relevant.filter(s => s.published && s.work_date >= data.today);
    const unconfirmed = published.filter(s => responseFor(s) !== 'Confirmed');
    const gaps = data.stores.reduce((n,shop) => n + days.filter(d => d >= data.today && gapRanges(shop.id,d,relevant).length).length,0);
    const rows = data.stores.map(shop => `<tr><td><button type="button" class="link store-key ${tone(shop)}" data-shop="${shop.id}">${badge(shop)}</button>
      <div class="muted small">${hm(relevant.filter(s=>s.store_id===shop.id).reduce((v,s)=>v+net(s),0))} scheduled</div></td>${days.map(day => {
        const shifts = relevant.filter(s => sameDay(s,day,shop.id)).sort((a,b)=>a.start.localeCompare(b.start));
        const hours = hoursOn(shop.id,day);
        const gap = gapRanges(shop.id,day,shifts);
        return `<td data-slot="${shop.id}|${day}" class="${day===data.today?'today':''}">
          <button class="link small" type="button" data-open-day="${shop.id}|${day}">${hours ? hours.open+'–'+hours.close : 'Closed'}</button>
          ${shifts.map(s => {
            const warnings = checks(s,pool);
            return `<button class="chip assignment tile ${tone(shop)} ${s.published?'':'draft'}" draggable="${!data.locked_at && s.work_date>=data.today}" data-tile="${s.id}" type="button">
            ${esc(person(s.staff_id).name)}<small>${s.start}–${s.end}</small><small>${s.published ? responseFor(s) : 'Draft'}</small>
            ${warnings.length ? `<span class="over small">${warnings.join(' · ')}</span>` : ''}</button>`;
          }).join('')}
          ${gap.length ? `<div class="gap">Gap ${gap.map(x=>x.join('–')).join(', ')}</div>` : ''}
          ${shifts.length===1 && shifts[0].break_minutes ? '<div class="small muted">Check break cover</div>' : ''}
          ${!data.locked_at && !closed(shop.id,day) ? `<button type="button" class="link small" data-add-day="${shop.id}|${day}">+ Add</button>` : ''}</td>`;
      }).join('')}</tr>`).join('');
    return `<section class="card"><div class="bar"><div class="group">${[0,1].map(i => `<button class="btn ${week===i?'primary':''}" data-week="${i}">Week ${i+1} · ${dayText(addDays(data.start,i*7))}</button>`).join('')}</div>
      <div class="group"><button class="btn" data-print>Print</button><button class="btn primary" data-auto="all" ${data.locked_at?'disabled':''}>Suggest shifts</button></div></div>
      <div class="group"><strong>${relevant.filter(s=>!s.published).length} drafts</strong><span>·</span>${gaps} store days with gaps<span>·</span>${published.length-unconfirmed.length}/${published.length} upcoming shifts confirmed</div>
      <div class="muted small">Publish all stores from Roster. Drag a shift or tap it to move or reassign. Select opening hours to close a date. Coverage includes drafts. Check break cover separately.</div>
      <div class="scroll"><table class="roster board"><thead><tr><th>Store</th>${days.map(d=>`<th>${dayText(d)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
      ${unconfirmed.length ? `<details><summary>Waiting for confirmation (${unconfirmed.length})</summary>${unconfirmed.map(s=>`<div class="line">${esc(shiftLabel(s))} · ${responseFor(s)}</div>`).join('')}</details>`:''}</section>`;
  }

  function moveDialog(id, slot) {
    const s=data.shifts.find(x=>x.id===id);
    if (!s || data.locked_at) return;
    const [shop,day]=slot ? slot.split('|') : [s.store_id,s.work_date];
    const {form} = openDialog('Move or reassign',`<strong>${esc(shiftLabel(s))}</strong>
      <div class="form"><label>Store<select name="shop">${data.stores.map(x=>`<option value="${x.id}" ${x.id===Number(shop)?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label>Date<input type="date" name="day" required value="${day}" min="${data.today}" max="${addDays(data.start,13)}"></label>
      <label class="wide">Staff<select name="person" required></select></label></div>
      <div class="notice">Times and break stay the same. Reassignment clears the staff note. ${s.published?'Published changes are immediate. Send pending emails afterwards.':'The shift stays a draft.'}</div>`,
      v=>{
        if (s.staff_id===Number(v.person) && s.store_id===Number(v.shop) && s.work_date===v.day) throw new Error('Choose a different day, store or person.');
        if (!hoursOn(Number(v.shop),v.day)) throw new Error('This store is closed.');
        return rpc({action:'move',id:s.id,version:s.updated_at,staff_id:Number(v.person),store_id:Number(v.shop),work_date:v.day});
      },'<button class="btn" type="button" data-edit-original>Edit times</button>','Move shift');
    const update=()=>{
      const candidates=data.staff.filter(p=>p.active && p.store_ids.includes(Number(form.elements.shop.value)));
      form.elements.person.innerHTML='<option value="">Choose staff</option>'+candidates.map(p=>`<option value="${p.id}" ${p.id===s.staff_id?'selected':''}>${esc(p.name)}</option>`).join('');
    };
    form.elements.shop.onchange=update;
    update();
    form.querySelector('[data-edit-original]').onclick=()=>{ $('dialog').close();openCell(s.staff_id,s.work_date,s); };
  }
  function requestView() {
    const list = data.requests;
    return `<section class="card"><div><h2>Leave and shift requests</h2><div class="small muted">All stores and dates · Approved changes take effect immediately. Use Email now in Roster after checking the changes.</div></div>
      ${list.length ? list.map(r=>`<div class="bar line">
      <div><strong>${esc(r.owner)}${r.peer?' → '+esc(r.peer):''}</strong> <span class="tag ${r.status==='pending'?'warn':''}">${esc(r.status)}</span>
      <div>${esc(r.details)}${r.minutes?' · '+hm(r.minutes):''}</div>
      ${r.affected?.length ? `<div class="notice">Full-day approval removes ${r.affected.map(x=>esc(x.label)+(x.published?'':' (draft)')).join(', ')}</div>`:''}</div>
      ${r.status==='pending'?`<div class="group"><button type="button" class="btn danger" data-deny="${r.id}">Decline</button><button type="button" class="btn primary" data-grant="${r.id}">Approve</button></div>`:''}</div>`).join(''):'No recent requests.'}
      </section>`;
  }
  function planningRules() {
    const fields=[['travel','Travel between stores (min)',240],['rest','Rest overnight (hours)',24],['daily','Net hours per day',24],['days','Consecutive days',14],['delay','Missing PIN alert (min)',180]];
    return `<form class="card" data-form="planning"><h2>Planning and attendance alerts</h2>
      <div class="small muted">Suggestions respect these limits. Short rest and long shifts are warnings for manual scheduling. Missing PIN alerts refresh every minute while Staff Schedule is open.</div>
      <div class="form">${fields.map(([key,name,max])=>`<label>${name}<input type="number" required min="${['daily','days'].includes(key)?1:0}" max="${max}" name="${key}" value="${data.rules[key]}"></label>`).join('')}</div>
      <div class="error" role="alert"></div><div><button class="btn">Save planning rules</button></div></form>`;
  }
  function requestBadge(count) {
    document.querySelector('[data-tab="requests"]').textContent = 'Requests' + (count ? ' ('+count+')' : '');
  }
  document.addEventListener('dragstart', event=>{
    const tile=event.target.closest('[data-tile]');
    if (tile) event.dataTransfer.setData('application/x-techm8-shift',tile.dataset.tile);
  });
  document.addEventListener('dragover', event=>{
    if (event.target.closest('[data-slot]') && event.dataTransfer.types.includes('application/x-techm8-shift')) event.preventDefault();
  });
  document.addEventListener('drop',event=>{
    const slot=event.target.closest('[data-slot]');
    if (!slot || $('view').inert) return;
    event.preventDefault();
    moveDialog(Number(event.dataTransfer.getData('application/x-techm8-shift')),slot.dataset.slot);
  });
  let polling = false;
  async function checkAlerts() {
    if (!data || document.hidden || polling || $('view').inert) return;
    const version=loadNumber;
    polling=true;
    try {
      const next=await rpc({action:'alerts'});
      if(version===loadNumber) {
        alertsView(next.alerts);
        requestBadge(next.pending);
        if (tab==='requests' && next.pending!==data.requests.filter(r=>r.status==='pending').length && !$('dialog').open) await load();
      }
    } catch {
      $('liveAlerts').hidden=false;
      $('liveAlerts').textContent='Could not refresh clock-in alerts. Refresh to reconnect.';
    } finally {polling=false;}
  }
  if (typeof setInterval==='function') setInterval(checkAlerts,60000);
  document.addEventListener('visibilitychange', checkAlerts);

  // Store IDs are stable across tabs. The preferred shop only preselects new shifts.
  const labels = new Map([
    ['parkridge',['PR','Park Ridge']], ['fairfield',['FF','Fairfield']],
    ['northlakes',['NL','North Lakes']], ['toowong',['TW','Toowong']],
    ['booval',['BV','Booval']], ['brassall',['BR','Brassall']]
  ]);
  const storeLabel = shop => labels.get(shop.code) || [shop.code.toUpperCase(),shop.name];
  const tone = shop => labels.has(shop.code) ? 'shop-'+shop.code : 'shop-default';
  const badge = shop => `<b>${esc(storeLabel(shop)[0])}</b> ${esc(storeLabel(shop)[1])}`;
  const availableShops = (p,day) => data.stores.filter(shop => p.active && p.store_ids.includes(shop.id)
    && !closed(shop.id,day) && (!p.starts_on || p.starts_on<=day) && (!p.ends_on || p.ends_on>=day)
    && !data.shifts.some(s => s.staff_id===p.id && sameDay(s,day,shop.id)));

  function rosterView() {
    const days = weeklyDays(), locked = Boolean(data.locked_at);
    const shifts = data.shifts.filter(s => days.includes(s.work_date));
    const drafts = shifts.filter(s => !s.published).length;
    const people = data.staff.filter(p => (p.active && p.store_ids.some(id => store(id).id != null))
      || data.shifts.some(s => s.staff_id===p.id) || data.leave.some(l => l.staff_id===p.id));
    const waiting = data.pending_email;
    const missingEmail = people.filter(p => !p.has_email && shifts.some(s=>s.staff_id===p.id && s.work_date>=data.today));
    const keys = data.stores.map(shop => `<button type="button" class="store-key ${tone(shop)}" data-prefer="${shop.id}"
      aria-pressed="${preferredShop===shop.id}" title="Preselect ${esc(shop.name)} for new shifts">${badge(shop)}</button>`).join('');
    const heads = days.map(day => {
      const gaps = data.stores.map(shop => [shop,coverage(shop.id,day)]).filter(([,gap])=>gap);
      return `<th scope="col" class="${day===data.today?'today':''}">${dayText(day)}
        ${gaps.length ? `<details class="gap"><summary>${gaps.length} to check</summary>${gaps.map(([shop,gap])=>`<div class="gap-detail ${tone(shop)}">${esc(storeLabel(shop)[0])} · ${esc(gap)}</div>`).join('')}</details>` : '<div class="covered">Covered</div>'}</th>`;
    }).join('');
    const rows = people.map(item => {
      const sum = item.summary.weeks[week], other = item.summary.weeks[1 - week];
      const size = sum.projected && other.projected && sum.projected !== other.projected ? (sum.projected > other.projected ? 'Big week' : 'Small week') : '';
      const cells = days.map(day => {
        const slots = shifts.filter(s => s.staff_id===item.id && s.work_date===day).sort((a,b)=>a.start.localeCompare(b.start));
        const leave = data.leave.find(l=>l.staff_id===item.id && l.work_date===day);
        const key = item.id+'|'+day;
        const chips = slots.map(s => {
          const shop=store(s.store_id);
          return `<button type="button" class="chip assignment ${tone(shop)} ${s.published?'':'draft'}" data-shift="${s.id}"
            ${locked?'disabled':''} title="${esc(shiftLabel(s))}"><span>${esc(storeLabel(shop)[1])}</span>
            <strong>${s.start}–${s.end}</strong><small>${hm(net(s))} · ${s.published?responseFor(s):'Draft'}</small></button>`;
        }).join('');
        const flags = blocked(item.id,day).map(b=>`<span class="chip other">Unavailable<small>${b.starts.slice(0,5)}–${b.ends.slice(0,5)}</small></span>`).join('')
          + (data.requests.some(r=>r.staff_id===item.id && r.work_date===day && r.kind==='leave' && r.status==='pending') ? '<span class="gap">Leave requested</span>' : '')
          + (leave ? `<button type="button" data-leave-cell="${key}" class="chip leave" ${locked?'disabled':''}>${LEAVE[leave.leave_type]}<small>${hm(leave.minutes)}</small></button>` : '');
        const canAdd = !locked && (availableShops(item,day).length || (!leave && !slots.length));
        return `<td class="${day===data.today?'today':''}">${chips}${flags}
          ${canAdd?`<button class="cell ${chips||flags?'compact':''}" type="button" data-cell="${key}" aria-label="Add for ${esc(item.name)}, ${dayText(day)}"><span class="add">+ Add</span></button>`:''}</td>`;
      }).join('');
      const alert = sum.projected > data.settings.week_alert_minutes;
      return `<tr><td><strong>${esc(item.name)}</strong>${!item.active ? '<div class="over small">Check assignment</div>' : ''}<div class="small ${alert?'over':'muted'}">Week ${hm(sum.projected)}${size ? ` · ${size}` : ''}${alert?' · High':''}</div></td>${cells}<td>${targetText(item.summary)}</td></tr>`;
    }).join('');
    return `<section class="card">
      <div class="bar"><div class="group"><h2>All stores</h2>
        ${[0,1].map(i=>`<button class="btn ${week===i?'primary':''}" type="button" data-week="${i}" aria-pressed="${week===i}">Week ${i+1} · ${dayText(addDays(data.start,i*7),{day:'numeric',month:'short'})}</button>`).join('')}
      </div><div class="group">
        <button class="btn" type="button" data-print>Print</button>
        <button class="btn" type="button" data-auto="all" ${locked?'disabled':''}>Suggest shifts</button>
        <button class="btn" type="button" data-copy ${locked?'disabled':''}>Copy previous week</button>
        <button class="btn primary" type="button" data-publish ${!drafts||locked?'disabled':''}>${drafts?`Publish and email ${drafts} shift${drafts===1?'':'s'}`:shifts.length?'All published':'No drafts'}</button>
      </div></div>
      <div class="group store-keys">${keys}<span class="small muted">${preferredShop!=null?'Selected for new shifts · click again to clear':'Choose a default for new shifts'}</span></div>
      <div class="small muted screen-note">All stores stay visible. Click a shift to edit it. Coverage includes drafts and excludes breaks. Past shifts without PIN tracking are estimates.</div>
      ${missingEmail.length?`<div class="notice">No email address for ${missingEmail.map(x=>esc(x.name)).join(', ')}.</div>`:''}
      ${waiting.length?`<div class="notice bar"><span>All stores · Roster changed but not emailed yet: ${waiting.map(esc).join(', ')}.</span><button class="btn" type="button" data-email>Email ${waiting.length===1?'them':`${waiting.length} staff`} now</button></div>`:''}
      <div class="scroll roster-scroll"><table class="roster united"><thead><tr><th>Staff</th>${heads}<th>Fortnight</th></tr></thead><tbody>${rows || '<tr><td colspan="9">No staff assigned.</td></tr>'}</tbody></table></div>
    </section>`;
  }

  const absences = item => data.shifts.filter(shift => !item.pin_exempt && shift.staff_id === item.id && shift.published && shift.work_date < data.today
    && store(shift.store_id).enabled_on && store(shift.store_id).enabled_on <= shift.work_date
    && !data.records.some(rec => rec.staff_id === item.id && rec.store_id === shift.store_id && rec.work_date === shift.work_date)
    && !data.leave.some(leave => leave.staff_id === item.id && leave.work_date === shift.work_date));

  function flagTags(record) {
    return record.flags.map(name => {
      const [label, tone] = FLAGS[name];
      const extra = name === 'late' ? ` ${record.late_minutes}m (${record.late_actual}m actual)` : name === 'early_leave' ? ` ${record.early_minutes}m (${record.early_actual}m actual)` : '';
      return `<span class="tag ${tone}">${label}${extra}</span>`;
    }).join('') || '<span class="muted">—</span>';
  }

  const estimateStores = estimate => estimate.store_ids.map(id => store(id).name).join(' + ');

  function timesheetView() {
    const people = data.staff.filter(item => item.store_ids.some(id => store(id).enabled_on) || data.records.some(rec => rec.staff_id === item.id)
      || data.shifts.some(shift => shift.staff_id === item.id && shift.published) || data.leave.some(l => l.staff_id === item.id));
    const review = data.records.filter(rec => rec.needs_review).length;
    const finished = addDays(data.start, 13) < data.today;
    const rows = people.map(item => {
      const s = item.published_summary || item.summary, open = openStaff.has(item.id);
      const issues = [s.review && `<span class="tag bad">${s.review} to review</span>`, s.absences && `<span class="tag bad">${s.absences} absent</span>`,
        s.late_count && `<span class="tag warn">Late ${s.late_count}× · ${s.late_minutes}m</span>`, s.early_count && `<span class="tag warn">Left early ${s.early_count}× · ${s.early_minutes}m</span>`].filter(Boolean).join('');
      const detail = !open ? '' : [
        ...data.records.filter(rec => rec.staff_id === item.id).map(rec => [rec.work_date, `<tr><td>${dayText(rec.work_date)}<div class="small muted">${esc(store(rec.store_id).name)}</div></td><td>${rec.roster_start ? `${rec.roster_start}–${rec.roster_end}` : '—'}</td><td>${clock(rec.clock_in)}–${rec.clock_out ? clock(rec.clock_out) : rec.on_break_since ? 'on break' : rec.work_date === data.today ? 'working' : '?'}</td><td>${rec.break_minutes}m</td><td class="num">${rec.worked_minutes === null ? '?' : hm(rec.worked_minutes)}</td><td>${flagTags(rec)}</td><td><button class="btn" type="button" data-record="${rec.id}" ${data.locked_at ? 'disabled' : ''}>Edit</button></td></tr>`]),
        ...(s.estimates || []).map(e => [e.work_date, `<tr><td>${dayText(e.work_date)}<div class="small muted">${esc(estimateStores(e))}</div></td><td colspan="3">Published roster</td><td class="num">${hm(e.minutes)}</td><td><span class="tag">Estimated · No PIN</span></td><td></td></tr>`]),
        ...absences(item).map(shift => [shift.work_date, `<tr><td>${dayText(shift.work_date)}<div class="small muted">${esc(store(shift.store_id).name)}</div></td><td>${shift.start}–${shift.end}</td><td>—</td><td>—</td><td class="num">0h</td><td><span class="tag bad">Absent</span></td><td><button class="btn" type="button" data-new-record="${item.id}|${shift.store_id}|${shift.work_date}" ${data.locked_at ? 'disabled' : ''}>Add times</button></td></tr>`]),
        ...data.leave.filter(leave => leave.staff_id === item.id).map(leave => [leave.work_date, `<tr><td>${dayText(leave.work_date)}</td><td colspan="3">${LEAVE[leave.leave_type]}</td><td class="num">${leave.leave_type === 'unpaid' ? '0h' : hm(leave.minutes)}</td><td></td><td></td></tr>`])
      ].sort((a, b) => a[0].localeCompare(b[0])).map(entry => entry[1]).join('');
      return `<tr class="person"><td><button type="button" data-person="${item.id}" aria-expanded="${open}">${open ? '▾' : '▸'} ${esc(item.name)}</button></td><td class="num">${s.target === null ? '—' : hm(s.target)}</td><td class="num">${hm(s.rostered)}</td><td class="num"><strong>${hm(s.actual)}</strong></td><td class="num">${hm(s.leave)}</td><td class="num">${hm(s.untracked)}</td><td class="num ${s.difference > 0 ? 'over' : ''}">${s.difference === null ? '—' : (s.difference > 0 ? '+' : '') + hm(s.difference)}</td><td>${issues || '<span class="muted">—</span>'}</td></tr>
        ${open ? `<tr><td colspan="8"><div class="scroll"><table><thead><tr><th>Day</th><th>Roster</th><th>Actual</th><th>Break</th><th class="num">Paid hours</th><th>Notes</th><th></th></tr></thead><tbody>${detail || '<tr><td colspan="7" class="muted">Nothing recorded in this fortnight.</td></tr>'}</tbody></table></div><button class="btn" type="button" data-new-record="${item.id}" ${data.locked_at ? 'disabled' : ''}>Add missing day</button></td></tr>` : ''}`;
    }).join('');
    return `<section class="card">
      <div class="bar"><div><h2>Hours this fortnight</h2><div class="small muted">Drafts excluded. Difference = worked + paid leave + estimates for stores without PIN attendance + upcoming roster − target. Late minutes are recorded only; they are not deducted from paid hours.</div></div>
        <div class="group"><button class="btn" type="button" data-export>Export CSV</button><button class="btn" type="button" data-print>Print</button>
        ${data.locked_at ? '<button class="btn danger" type="button" data-unlock>Unlock</button>' : `<button class="btn primary" type="button" data-lock ${!finished || review ? 'disabled' : ''} title="${!finished ? 'Available after the fortnight ends' : review ? 'Resolve the records to review first' : ''}">Lock fortnight</button>`}</div></div>
      ${review ? `<div class="notice">${review} record${review === 1 ? ' needs' : 's need'} review. Open the staff member and check the red notes.</div>` : ''}
      <div class="scroll"><table><thead><tr><th>Staff</th><th class="num">Target</th><th class="num">Rostered</th><th class="num">Worked</th><th class="num">Paid leave</th><th class="num">Estimated</th><th class="num">Difference</th><th>Notes</th></tr></thead><tbody>${rows || '<tr><td colspan="8">No attendance staff yet.</td></tr>'}</tbody></table></div>
    </section>`;
  }

  function auditText(entry) {
    const names = { move:'Moved shift', closure:'Changed store closure', plan:'Saved suggested drafts', rules:'Changed planning rules', approve_request:'Approved request', deny_request:'Declined request', approve_travel:'Approved short travel', save_shift: 'Saved shift', delete_shift: 'Removed shift', copy_week: 'Copied week', publish: 'Published roster', save_leave: 'Saved leave', delete_leave: 'Removed leave', save_record: 'Edited times', delete_record: 'Removed times', save_staff: 'Changed target', save_settings: 'Changed rules', save_hours: 'Changed opening hours', email_roster: 'Emailed roster', approve_device: 'Approved computer', revoke_device: 'Blocked computer', lock: 'Locked fortnight', unlock: 'Unlocked fortnight', clock_in: 'Started work', clock_out: 'Finished work', break_start: 'Started break', break_end: 'Ended break', resume: 'Resumed work', transfer_out: 'Moved to another store' };
    const value = row => !row ? '' : row.clock_in ? `${clock(row.clock_in)}–${clock(row.clock_out) || '…'}` : row.start_time ? `${row.start_time.slice(0, 5)}–${row.end_time.slice(0, 5)}` : '';
    const before = value(entry.before_data), after = value(entry.after_data);
    return { title: names[entry.action] || entry.action, change: before && after && before !== after ? `${before} → ${after}` : after || before };
  }

  function settingsView() {
    const s = data.settings;
    const people = data.staff.filter(item => item.active && item.store_ids.some(id => data.stores.some(shop => shop.id === id)));
    return `<div style="display:grid;gap:16px">
      ${planningRules()}
      <form class="card" data-form="settings"><h2>Rules</h2><div class="form">
        <label>Fortnight starts (Monday)<input name="cycle_anchor" type="date" required value="${s.cycle_anchor}"></label>
        <label>Fortnight target (hours)<input name="target" type="number" min="0" max="336" step="0.25" required value="${s.default_target_minutes / 60}"></label>
        <label>Not late up to (minutes)<input name="grace" type="number" min="0" max="60" required value="${s.grace_minutes}"></label>
        <label>Round lateness up to (minutes)<input name="step" type="number" min="1" max="60" required value="${s.step_minutes}"></label>
        <label>Highlight a week above (hours)<input name="week" type="number" min="0" max="168" step="0.25" required value="${s.week_alert_minutes / 60}"></label>
      </div><div class="error" role="alert"></div><div><button class="btn primary">Save rules</button></div></form>
      <section class="card"><h2>Opening hours</h2><div class="small muted">New shifts start with these times. Copied from Google on 28 Dec 2026; if you change Google, change them here too.</div><div class="scroll"><table><thead><tr><th>Store</th>${DAYS.map(day => `<th>${day.slice(0, 3)}</th>`).join('')}<th></th></tr></thead><tbody>${data.stores.map(item => `<tr><td>${esc(item.name)}</td>${DAYS.map((_, i) => `<td style="white-space:nowrap">${item.hours[i + 1] ? `${item.hours[i + 1].open}–${item.hours[i + 1].close}` : '<span class="muted">Closed</span>'}</td>`).join('')}<td><button class="btn" type="button" data-hours="${item.id}">Edit</button></td></tr>`).join('')}</tbody></table></div></section>
      <section class="card"><h2>Store computers</h2><div class="small muted">Times from a new computer count, but stay marked for review until you approve it.</div><div class="scroll"><table><thead><tr><th>Store</th><th>Name</th><th>First used</th><th>Status</th><th></th></tr></thead><tbody>
        ${data.devices.map(item => `<tr><td>${esc(store(item.store_id).name)}</td><td>${esc(item.label) || '—'}</td><td>${new Date(item.created_at).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', dateStyle: 'medium', timeStyle: 'short' })}<div class="small muted">by ${esc(item.first_staff_name)}</div></td><td>${item.revoked_at ? '<span class="tag bad">Blocked</span>' : item.approved_at ? '<span class="tag ok">Approved</span>' : '<span class="tag warn">Waiting</span>'}</td><td class="group">${!item.approved_at || item.revoked_at ? `<button class="btn primary" type="button" data-approve="${item.id}">Approve</button>` : ''}${item.revoked_at ? '' : `<button class="btn danger" type="button" data-revoke="${item.id}">Block</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">A computer appears here after someone starts work on it.</td></tr>'}
      </tbody></table></div></section>
      <section class="card"><h2>Staff targets</h2><div class="scroll"><table><thead><tr><th>Staff</th><th>Fortnight target</th><th>Dates</th><th></th></tr></thead><tbody>${people.map(item => `<tr><td>${esc(item.name)}</td><td>${!item.has_target ? 'No target' : hm(item.target_minutes ?? s.default_target_minutes)}</td><td>${item.starts_on ? `From ${dayText(item.starts_on)}` : ''} ${item.ends_on ? `Until ${dayText(item.ends_on)}` : ''}</td><td><button class="btn" type="button" data-staff="${item.id}">Edit</button></td></tr>`).join('')}</tbody></table></div></section>
      <section class="card"><h2>History</h2><div class="small muted">Latest 150 entries for this fortnight. Original punches stay here after a correction.</div><div class="scroll"><table><thead><tr><th>When</th><th>By</th><th>Action</th><th>Staff / day</th><th>Times</th><th>Reason</th></tr></thead><tbody>${data.audit.map(entry => { const text = auditText(entry); return `<tr><td>${new Date(entry.happened_at).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', dateStyle: 'short', timeStyle: 'short' })}</td><td>${esc(entry.actor)}</td><td>${esc(text.title)}</td><td>${entry.staff_id != null ? esc(person(entry.staff_id).name) : ''} ${entry.work_date ? dayText(entry.work_date) : ''}</td><td>${text.change}</td><td>${esc(entry.reason)}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">No changes yet.</td></tr>'}</tbody></table></div></section>
    </div>`;
  }

  // One dialog: each opener supplies the fields and what Save does.
  function openDialog(title, body, submit, buttons = '', saveLabel = 'Save') {
    const dialog = $('dialog');
    dialog.innerHTML = `<form method="dialog"><h2>${title}</h2>${body}<div class="error" role="alert"></div><div class="bar"><div class="group">${buttons}</div><div class="group"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">${saveLabel}</button></div></div></form>`;
    const form = dialog.querySelector('form');
    let saving = false;
    dialog.oncancel = event => { if (saving) event.preventDefault(); };
    const run = async (action, message) => {
      if (saving) return;
      saving = true;
      const controls = [...form.querySelectorAll('button')];
      controls.forEach(button => { button.disabled = true; });
      form.querySelector('.error').textContent = '';
      try {
        await action(Object.fromEntries(new FormData(form)), form);
        dialog.close();
        toast(message);
        await load();
      } catch (error) {
        saving = false;
        form.querySelector('.error').textContent = error.message;
        controls.forEach(button => { button.disabled = false; });
      }
    };
    form.onsubmit = event => { event.preventDefault(); run(submit, 'Saved.'); };
    dialog.showModal();
    return { form, run };
  }

  function openCell(staffId, day, shift = null, editLeave = false) {
    const shops = availableShops(person(staffId),day);
    let storeId = shift?.store_id ?? (shops.some(x=>x.id===preferredShop) ? preferredShop : shops.length===1 ? shops[0].id : null);
    const leaveFirst = editLeave || (!shift && !shops.length);
    const leave = data.leave.find(item => item.staff_id === staffId && item.work_date === day);
    const others = data.shifts.filter(s => s.staff_id === staffId && s.work_date === day && s.id !== shift?.id);
    const defaultBreak = () => data.shifts.filter(item => item.staff_id === staffId && item.store_id === storeId)
      .sort((a,b)=>b.work_date.localeCompare(a.work_date))[0]?.break_minutes ?? 30;
    let open = hoursOn(storeId, day);
    const value = shift || { start: open?.open || '09:00', end: open?.close || '17:00', break_minutes: defaultBreak(), note: '' };
    const { form, run } = openDialog(`${esc(person(staffId).name)} · ${dayText(day)}`, `
      ${others.map(s => `<div class="notice">Also at ${esc(store(s.store_id).name)} · ${s.start}–${s.end}${s.published ? '' : ' · Draft'}</div>`).join('')}
      <label class="check"><input type="radio" name="kind" value="shift" ${leaveFirst ? '' : 'checked'} ${!shift&&!shops.length?'disabled':''}> Shift</label>
      <div class="group store-keys" data-kind="shift">
        ${shift ? `<span class="store-key ${tone(store(storeId))}">${badge(store(storeId))}</span><button class="btn" type="button" data-change-shop>Move shift</button>` :
          shops.map(shop=>`<button type="button" class="store-key ${tone(shop)}" aria-pressed="${shop.id===storeId}" data-pick-shop="${shop.id}">${badge(shop)}</button>`).join('')}
      </div>
      <div class="form" data-kind="shift"><label>Start<input name="start" type="time" value="${value.start}"></label><label>End<input name="end" type="time" value="${value.end}"></label><label>Midbreak (minutes)<input name="break_minutes" type="number" min="0" max="240" value="${value.break_minutes}"></label><label class="wide">Note for staff<input name="note" maxlength="200" value="${esc(value.note)}"></label></div>
      <div class="small" data-kind="shift" data-duration aria-live="polite"></div>
      <label class="check"><input type="radio" name="kind" value="leave" ${leaveFirst ? 'checked' : ''}> Leave</label>
      <div class="form" data-kind="leave"><label>Type<select name="leave_type">${Object.entries(LEAVE).map(([key, label]) => `<option value="${key}" ${leave?.leave_type === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label>Hours<input name="hours" type="number" min="0.25" max="24" step="any" value="${Number(((leave?.minutes || (shift ? net(shift) : 456)) / 60).toFixed(2))}"></label></div>
      ${shift || others.length ? '<div data-kind="leave" class="notice">Leave applies across all stores. Existing shifts stay visible. Remove full-day shifts first or confirm partial leave.</div>' : ''}
      ${leave ? '<div data-kind="shift" class="notice">This day already has leave. Saving a shift keeps that leave.</div>' : ''}
      ${shift?.published ? '<div class="small muted">This shift is published. Staff will see the change straight away. Use “Email now” on the roster when you have finished.</div>' : ''}`,
    async values => {
      if (values.kind === 'leave') {
        if (!(Number(values.hours) > 0)) throw new Error('Enter leave hours.');
        if ((shift || others.length) && !confirm('Keep the existing shifts and record leave on the same day?')) throw new Error('No changes made.');
        return rpc({ action: 'save_leave', expected_at: leave?.updated_at ?? null, confirm_leave: Boolean(shift || others.length), staff_id: staffId, work_date: day, leave_type: values.leave_type, minutes: Math.round(values.hours * 60) });
      }
      if (storeId == null) throw new Error('Choose a store.');
      if (!values.start || !values.end || values.break_minutes === '') throw new Error('Enter the start, end and break.');
      const conflict = others.find(s => s.start < values.end && s.end > values.start);
      if (conflict) throw new Error(`Overlaps ${store(conflict.store_id).name} ${conflict.start}–${conflict.end}.`);
      if (net(values) <= 0) throw new Error('The shift must be longer than the break.');
      if (leave && !confirm('Keep the leave and save a shift on the same day?')) throw new Error('No changes made.');
      const warnings=checks({staff_id:staffId,store_id:storeId,work_date:day,id:shift?.id,...values},allShifts()).filter(w=>w!=='Leave');
      if (warnings.includes('Unavailable')) throw new Error('This staff member is unavailable during the shift.');
      if (warnings.length && !confirm(warnings.join(' · ')+'. Approve this exception?')) throw new Error('No changes made.');
      return rpc({ action: 'save_shift', approve_travel:warnings.includes('Short travel'), id: shift?.id, expected_at: shift?.updated_at, confirm_leave: Boolean(leave), staff_id: staffId, store_id: storeId, work_date: day, start: values.start, end: values.end, break_minutes: Number(values.break_minutes), note: values.note });
    }, `${shift ? '<button class="btn danger" type="button" data-remove="shift">Remove shift</button>' : ''}${leave ? '<button class="btn danger" type="button" data-remove="leave">Remove leave</button>' : ''}`);
    const show = () => {
      form.querySelectorAll('[data-kind]').forEach(box => {
        box.hidden = box.dataset.kind !== form.elements.kind.value;
        box.querySelectorAll('input,select').forEach(input => { input.disabled = box.hidden; });
      });
      const { start, end, break_minutes } = form.elements;
      const minutes = net({ start: start.value, end: end.value, break_minutes: break_minutes.value });
      const outside = open && (start.value < open.open || end.value > open.close);
      form.querySelector('[data-duration]').textContent = storeId == null ? 'Choose a store to load opening hours.' : minutes > 0 && break_minutes.value !== ''
        ? `Net shift · ${hm(minutes)}${outside ? ' · Outside opening hours' : ''}` : 'Check shift times and break.';
    };
    form.querySelector('[data-change-shop]')?.addEventListener('click',()=>{ $('dialog').close(); moveDialog(shift.id); });
    const choices = form.querySelectorAll('[data-pick-shop]');
    choices.forEach(button => {
      button.onclick = () => {
        if (storeId === Number(button.dataset.pickShop)) return;
        storeId = Number(button.dataset.pickShop);
        choices.forEach(choice => choice.setAttribute('aria-pressed', String(choice===button)));
        open = hoursOn(storeId,day);
        form.elements.start.value = open?.open || '09:00';
        form.elements.end.value = open?.close || '17:00';
        form.elements.break_minutes.value = String(defaultBreak());
        show();
      };
    });
    form.addEventListener('input', show); show();
    form.querySelectorAll('[data-remove]').forEach(button => {
      button.onclick = () => {
        const removingShift = button.dataset.remove === 'shift';
        const item = removingShift ? shift : leave;
        const label = removingShift ? `${store(storeId).name} shift (${shift.start}–${shift.end})` : 'leave across all stores';
        if (confirm(`Remove ${label} for ${person(staffId).name} on ${dayText(day)}?${removingShift && shift.published ? ' This takes effect immediately.' : ''}`))
          run(() => rpc({ action: 'delete_' + button.dataset.remove, id: item.id, expected_at: item.updated_at }), 'Removed.');
      };
    });
  }

  function openRecord(record, preset = {}) {
    const staffId = record?.staff_id ?? preset.staffId;
    const enabled = data.stores.filter(item => item.enabled_on);
    const breakRow = item => `<div class="group" data-break><input type="time" aria-label="Break start" value="${clock(item?.start)}"> – <input type="time" aria-label="Break end" value="${clock(item?.end)}"> <button class="btn" type="button" data-drop>Remove</button></div>`;
    const last = addDays(data.start, 13) < data.today ? addDays(data.start, 13) : data.today;
    const { form, run } = openDialog(`${esc(person(staffId).name)}${record ? ` · ${dayText(record.work_date)}` : ' · Add times'}`, `
      ${record ? `<div>${flagTags(record)}</div>` : ''}
      <div class="form">
        ${record ? '' : `<label>Store<select name="store_id">${enabled.map(item => `<option value="${item.id}" ${item.id === preset.storeId ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label><label>Day<input name="work_date" type="date" required min="${data.start}" max="${last}" value="${preset.day || last}"></label>`}
        <label>Started<input name="clock_in" type="time" required value="${clock(record?.clock_in)}"></label><label>Finished<input name="clock_out" type="time" ${record?.work_date === data.today ? '' : 'required'} value="${clock(record?.clock_out)}"></label>
      </div>
      <div style="display:grid;gap:8px"><strong>Midbreak</strong><div data-breaks style="display:grid;gap:8px">${(record?.breaks || []).map(breakRow).join('')}</div><div><button class="btn" type="button" data-add-break>Add break</button></div></div>
      <label class="check"><input name="early_approved" type="checkbox" ${record?.early_approved ? 'checked' : ''}> Pay time worked before the rostered start</label>
      ${record ? '<label class="check"><input name="use_current_roster" type="checkbox"> Check lateness against the current roster</label>' : ''}
      <div class="form"><label class="wide">Reason (required)<input name="reason" required maxlength="300"></label></div>`,
    async (values, element) => rpc({ action: 'save_record', expected_record: record, id: record?.id, staff_id: staffId, store_id: values.store_id && Number(values.store_id), work_date: values.work_date, clock_in: values.clock_in, clock_out: values.clock_out,
      early_approved: Boolean(values.early_approved), use_current_roster: Boolean(values.use_current_roster), reason: values.reason,
      breaks: [...element.querySelectorAll('[data-break]')].map(row => { const [start, end] = row.querySelectorAll('input'); return { start: start.value, end: end.value }; }).filter(item => item.start || item.end) }),
    record ? '<button class="btn danger" type="button" data-delete>Remove record</button>' : '');
    form.addEventListener('click', event => {
      if (event.target.matches('[data-add-break]')) form.querySelector('[data-breaks]').insertAdjacentHTML('beforeend', breakRow());
      if (event.target.matches('[data-drop]')) event.target.closest('[data-break]').remove();
      if (event.target.matches('[data-delete]') && form.elements.reason.reportValidity() && confirm('Remove this whole attendance record? The original times stay in History.')) run(values => rpc({ action: 'delete_record', expected_record: record, id: record.id, reason: values.reason }), 'Removed.');
    });
  }

  function openHours(item) {
    openDialog(`${esc(item.name)} · Opening hours`, `<div class="small muted">Leave both times empty when the store is closed.</div>${DAYS.map((day, i) => `<div class="group" data-day="${i + 1}"><strong style="width:92px">${day}</strong><input type="time" aria-label="${day} open" value="${item.hours[i + 1]?.open || ''}"> – <input type="time" aria-label="${day} close" value="${item.hours[i + 1]?.close || ''}"></div>`).join('')}`,
    async (values, form) => {
      const hours = {};
      form.querySelectorAll('[data-day]').forEach(row => {
        const [open, close] = [...row.querySelectorAll('input')].map(input => input.value), name = DAYS[row.dataset.day - 1];
        if (!open && !close) return;
        if (!open || !close || close <= open) throw new Error(`Check the times for ${name}.`);
        hours[row.dataset.day] = { open, close };
      });
      return rpc({ action: 'save_hours', store_id: item.id, hours });
    });
  }

  function openStaffSettings(item) {
    openDialog(`${esc(item.name)} · Target`, `<label class="check"><input name="has_target" type="checkbox" ${item.has_target ? 'checked' : ''}> Has a fortnight target</label>
      <div class="form"><label>Hours (blank = default)<input name="hours" type="number" min="0" max="336" step="0.25" value="${item.target_minutes === null ? '' : item.target_minutes / 60}"></label><label>First day<input name="starts_on" type="date" value="${item.starts_on || ''}"></label><label>Last day<input name="ends_on" type="date" value="${item.ends_on || ''}"></label></div><div class="small muted">Turn the target off for casual staff. First and last day reduce the target for a part fortnight.</div>`,
    values => rpc({ action: 'save_staff', staff_id: item.id, has_target: Boolean(values.has_target), target_minutes: values.hours === '' ? '' : Math.round(values.hours * 60), starts_on: values.starts_on, ends_on: values.ends_on }));
  }

  function exportCsv() {
    const quote = value => { const text = String(value ?? ''); return `"${(/^[=+@\t\r]|^-\D/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`; };
    const hours = value => value === null ? '' : (value / 60).toFixed(2);
    const lines = [['Staff', 'Date', 'Store', 'Type', 'Roster start', 'Roster end', 'Started', 'Finished', 'Break minutes', 'Paid hours', 'Late recorded', 'Late actual', 'Left early recorded', 'Notes']];
    data.staff.forEach(item => {
      data.records.filter(rec => rec.staff_id === item.id).forEach(rec => lines.push([item.name, rec.work_date, store(rec.store_id).name, 'Work', rec.roster_start, rec.roster_end, clock(rec.clock_in), clock(rec.clock_out), rec.break_minutes, rec.clock_out ? hours(rec.worked_minutes) : '', rec.late_minutes, rec.late_actual, rec.early_minutes, rec.flags.map(flag => FLAGS[flag][0]).join('; ')]));
      data.leave.filter(leave => leave.staff_id === item.id).forEach(leave => lines.push([item.name, leave.work_date, '', LEAVE[leave.leave_type], '', '', '', '', '', leave.leave_type === 'unpaid' ? '0.00' : hours(leave.minutes)]));
      (item.summary.estimates || []).forEach(e => lines.push([item.name, e.work_date, estimateStores(e), 'Estimated from published roster', '', '', '', '', '', hours(e.minutes), '', '', '', 'No PIN attendance']));
      absences(item).forEach(shift => lines.push([item.name, shift.work_date, store(shift.store_id).name, 'Absent', shift.start, shift.end, '', '', '', '0.00']));
    });
    const header = lines.shift();
    lines.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    lines.unshift(header);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\ufeff' + lines.map(line => line.map(quote).join(',')).join('\r\n')], { type: 'text/csv' }));
    link.download = `timesheet-${data.start}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function publish(button) {
    button.disabled = true;
    const start = weekStart();
    const drafts = data.shifts.filter(s => !s.published && s.work_date >= start && s.work_date <= addDays(start, 6));
    const recipients = [...new Set(drafts.filter(s => s.work_date >= data.today && person(s.staff_id).has_email).map(s => s.staff_id))];
    const gaps = data.stores.filter(shop => weeklyDays().some(d => d >= data.today && coverage(shop.id,d))).map(shop=>storeLabel(shop)[0]);
    if (!confirm(`Publish ${drafts.length} shift(s) across all stores for ${dayText(start)} – ${dayText(addDays(start, 6))}?
Email: ${recipients.map(id => person(id).name).join(', ') || 'Nobody'}${gaps.length ? '\nCheck coverage: ' + gaps.join(', ') : ''}`)) {
      button.disabled = false;
      return;
    }
    const exceptions=drafts.map(s=>({s,w:checks(s,allShifts())})).filter(x=>x.w.length);
    if (exceptions.some(x=>x.w.includes('Unavailable'))) { button.disabled=false; return toast('Resolve unavailable shifts before publishing.'); }
    if (exceptions.length && !confirm('Review exceptions before publishing. Approve?\n'+exceptions.map(x=>shiftLabel(x.s)+' · '+x.w.join(', ')).join('\n'))) {button.disabled=false;return;}
    const expected_drafts = Object.fromEntries(drafts.map(s => [s.id, s.updated_at]));
    $('view').inert = true;
    try { await rpc({ action: 'publish_all', week_start: start, approve_travel:exceptions.some(x=>x.w.includes('Short travel')), expected_drafts }); }
    catch (error) { toast(error.message); $('view').inert = false; button.disabled = false; return; }
    try { const sent = recipients.length ? await emailRoster(recipients) : 0; toast(sent ? `Roster published. Emailed ${sent} staff.` : 'Roster published.'); }
    catch (error) { toast(`Roster published. ${error.message}`); }
    await load();
  }

  async function act(button, payload, message) {
    button.disabled = true;
    $('view').inert = true;
    try { const result = await rpc(payload); toast(typeof message === 'function' ? message(result) : message); await load(); }
    catch (error) { toast(error.message); $('view').inert = false; button.disabled = false; }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const d = button.dataset;
    if ('close' in d) return $('dialog').close();
    if ('retry' in d) return load();
    if (!data) return;
    if ($('view').inert) return;
    if (d.tab) { tab = d.tab; if (tab==='requests') load(); else render(); }
    else if (d.move) { date = d.move === '0' ? null : addDays(data.start, Number(d.move)); week = 0; load(); }
    else if ('refresh' in d) load();
    else if (d.week) { week = Number(d.week); render(); }
    else if (d.prefer) { preferredShop=preferredShop===Number(d.prefer)?null:Number(d.prefer);render(); }
    else if (d.shop) { preferredShop=Number(d.shop);tab='roster';render(); }
    else if (d.auto) previewPlan(data.stores.map(s=>s.id));
    else if (d.tile) moveDialog(Number(d.tile));
    else if (d.addDay) {
      const [id,day]=d.addDay.split('|');
      preferredShop=Number(id); tab='roster';render();
      $('view').querySelector('[data-cell$="|'+day+'"]')?.focus();
    }
    else if (d.openDay) {
      const [id,day]=d.openDay.split('|'), shop=Number(id), shut=closed(shop,day);
      if (day<data.today || data.locked_at) return toast('Choose an unlocked future date.');
      if (confirm(`${shut?'Restore regular hours for':'Mark closed for this date only ·'} ${store(shop).name}, ${dayText(day)}?`))
        act(button,{action:'closure',work_date:day,store_id:shop,closed:!shut},'Store calendar updated.');
    }
    else if (d.grant || d.deny) {
      const r=data.requests.find(x=>x.id===Number(d.grant||d.deny));
      const willRemove=d.grant && r.affected?.length;
      if (confirm(`${d.grant?'Approve':'Decline'} ${r.owner} · ${r.details}?${willRemove?' This removes '+r.affected.length+' shifts across all stores for this day.':''}`))
        act(button,{action:d.grant?'approve_request':'deny_request',id:r.id,version:r.version,
          replace_shifts:willRemove?Object.fromEntries(r.affected.map(s=>[s.id,s.version])):undefined},'Request updated.');
    }
    else if (d.shift) {
      const s=data.shifts.find(s=>s.id===Number(d.shift));
      if (s) openCell(s.staff_id,s.work_date,s);
    }
    else if (d.leaveCell) { const [id,day]=d.leaveCell.split('|'); openCell(Number(id),day,null,true); }
    else if (d.cell) { const [id, day] = d.cell.split('|'); openCell(Number(id), day); }
    else if ('copy' in d && confirm(`Copy last week's shifts from all stores as drafts from ${dayText(weekStart())}? Leave, closed days, clashes and ineligible staff will be skipped.`)) act(button, { action: 'copy_all', week_start: weekStart() }, result => `${result.affected} shifts copied as drafts${result.skipped ? `, ${result.skipped} skipped` : ''}.`);
    else if ('publish' in d) publish(button);
    else if ('email' in d && confirm('Email all pending staff across all stores? ' + data.pending_email.join(', '))) { button.disabled = true; $('view').inert = true; emailRoster().then(sent => toast(`Emailed ${sent} staff.`), error => toast(error.message)).then(load); }
    else if (d.hours) openHours(data.stores.find(item => item.id === Number(d.hours)));
    else if (d.person) { const id = Number(d.person); if (!openStaff.delete(id)) openStaff.add(id); render(); }
    else if (d.record) openRecord(data.records.find(item => item.id === Number(d.record)));
    else if (d.newRecord) { const [id, shop, day] = d.newRecord.split('|'); openRecord(null, { staffId: Number(id), storeId: Number(shop), day }); }
    else if (d.staff) openStaffSettings(data.staff.find(item => item.id === Number(d.staff)));
    else if (d.approve) openDialog('Approve this computer', '<div class="form"><label class="wide">Name<input name="label" required maxlength="60" placeholder="Front counter"></label></div>', values => rpc({ action: 'approve_device', id: Number(d.approve), label: values.label }), '', 'Approve');
    else if (d.revoke) { if (confirm('Block this computer? Future times from it will need review.')) act(button, { action: 'revoke_device', id: Number(d.revoke) }, 'Computer blocked.'); }
    else if ('export' in d) exportCsv();
    else if ('print' in d) window.print();
    else if ('lock' in d) {
      const drafts = data.shifts.filter(s => !s.published).length;
      const absent = data.staff.reduce((n, item) => n + item.summary.absences, 0);
      const estimated = data.staff.reduce((n, item) => n + item.summary.untracked, 0);
      const checks = [drafts && `${drafts} drafts excluded`, absent && `${absent} absences`, estimated && `${hm(estimated)} estimated without PINs`].filter(Boolean);
      if (confirm(`Lock ${$('periodLabel').textContent}? Rosters and times will be read-only.${checks.length ? '\n' + checks.join(' · ') : ''}`))
        act(button, { action: 'lock', date: data.start }, 'Fortnight locked.');
    }
    else if ('unlock' in d) openDialog('Unlock this fortnight', '<div class="form"><label class="wide">Reason (required)<input name="reason" required maxlength="300"></label></div>', values => rpc({ action: 'unlock', date: data.start, reason: values.reason }), '', 'Unlock');
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (form.dataset.form === 'planning') {
      event.preventDefault();
      return act(form.querySelector('button'),{...Object.fromEntries(new FormData(form)),action:'rules'},'Planning rules saved.');
    }
    if (form.dataset.form !== 'settings') return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form)), button = form.querySelector('button');
    button.disabled = true;
    try {
      await rpc({ action: 'save_settings', cycle_anchor: values.cycle_anchor, default_target_minutes: Math.round(values.target * 60), grace_minutes: Number(values.grace), step_minutes: Number(values.step), week_alert_minutes: Math.round(values.week * 60) });
      toast('Rules saved.'); date = null; await load();
    } catch (error) { form.querySelector('.error').textContent = error.message; button.disabled = false; }
  });

  window.Techm8StaffAuth.init({ rootSelector: '[data-auth-protected]', title: 'Schedule Admin Login', subtitle: 'Enter the admin password to manage rosters and hours.', requireLoginEmail: true, loginInputType: 'text', loginPlaceholder: 'Admin account',
    sessionKey: 'techm8_admin_session_token', createRpc: 'create_admin_session', verifyRpc: 'verify_admin_session', revokeRpc: 'revoke_admin_session' }).then(load);
})();
