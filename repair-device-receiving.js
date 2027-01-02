/* Append-only handover inspections on an existing repair ticket. */
(() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uuid = () => window.techm8RandomUUID ? window.techm8RandomUUID() : crypto.randomUUID();
  const date = value => new Date(value).toLocaleString('en-AU');
  const endpoint = () => `${window.TECHM8_SUPABASE.url}/functions/v1/pos-repair-receiving`;
  async function send(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, {...options, signal: controller.signal});
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.message || 'Receiving request failed. Please retry.');
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Receiving request timed out. Retry with the same details.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function request(options, payload) {
    const url = new URL(endpoint());
    const args = {store_code:options.storeCode,ticket_code:options.ticket.id};
    if (!payload) url.search = new URLSearchParams(args);
    return send(url, {method:payload?'POST':'GET',headers:{'Content-Type':'application/json','x-staff-session':options.getToken()},...(payload?{body:JSON.stringify({...args,...payload})}:{})});
  }
  async function imageData(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error('Each image must be under 20 MB.');
    if (!file.type.startsWith('image/')) throw new Error('Choose image files only.');
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch { throw new Error('This image could not be opened. Try JPG, PNG or a screenshot.'); }
    try {
      const scale = Math.min(1,2048 / Math.max(bitmap.width,bitmap.height));
      const canvas = document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      for(const quality of [.85,.65,.45]){const result=canvas.toDataURL('image/jpeg',quality);if(result.length<4100000)return result;}
      throw new Error('This image is too large. Try a smaller image.');
    } finally { bitmap.close(); }
  }
  async function upload(options,photo) {
    await send(`${window.TECHM8_SUPABASE.url}/functions/v1/pos-repair-updates`,{
      method:'POST',headers:{'Content-Type':'application/json','x-staff-session':options.getToken()},
      body:JSON.stringify({store_code:options.storeCode,ticket_code:options.ticket.id,id:photo.id,kind:'photo',data_url:photo.data,file_name:photo.name})
    });
    photo.uploaded=true;
  }
  const CANNOT_TEST_REASONS=['Device will not power on','No touch response'];
  const MAX_EXTRA_PHOTOS=10;
  const SIDES={front:'Front',back:'Back'};
  const chips=(name,choices,current)=>`<div class="repair-chip-row" data-receiving-choice="${name}">${choices.map(([value,label])=>`<button class="repair-chip ${value===current?'active':''}" type="button" data-value="${value}" aria-pressed="${value===current}">${label}</button>`).join('')}</div>`;
  function open(options) {
    const ticket=options.ticket;
    if(!ticket||ticket.active===false||ticket.closedAt||ticket.cardKind==='memo'||ticket.specialOrder)return;
    document.getElementById('deviceReceivingModal')?.remove();
    const previousFocus=document.activeElement;
    const draft={id:uuid(),front:null,back:null,extra:[],tests:{},testable:'yes',profile:ticket.intake?.testProfile==='computer'?'computer':'mobile',takingPhoto:'',busy:false};
    const root=document.createElement('div');root.id='deviceReceivingModal';root.className='modal-backdrop show receiving-modal';root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');root.setAttribute('aria-labelledby','deviceReceivingTitle');
    root.innerHTML=`<form class="receiving-panel" novalidate>
      <header><div><h2 id="deviceReceivingTitle">Receive device</h2><p>${esc(ticket.id)} · ${esc(ticket.title)} · ${esc(ticket.customerName)}</p></div><button type="button" data-receiving-close aria-label="Close receiving inspection">×</button></header>
      <p class="receiving-hint">Save a new inspection for this handover. The original intake, photos and paid deposit stay on the same repair ticket.</p>
      <label class="repair-field">Condition at this handover *<textarea id="receivingCondition" class="repair-input" maxlength="4000" placeholder="Screen, housing, existing damage, accessories handed over…"></textarea></label>
      <h3>Photos for this handover *</h3><p class="receiving-hint">Front and back photos are required.</p>
      <div class="receiving-sides">${['front','back'].map(side=>`<div class="receiving-side" data-receiving-side="${side}"><div class="receiving-side-view"></div><button type="button" class="repair-action" data-take-photo="${side}"></button></div>`).join('')}</div>
      <div id="receivingPhotos" class="receiving-photos"></div>
      <div class="receiving-photo-actions"><button type="button" class="repair-action" data-take-photo="extra">Add another photo</button></div>
      <input id="receivingPhotoInput" type="file" accept="image/*" capture="environment" hidden>
      <h3>Function test</h3>
      <div class="repair-field">Can this device be tested?${chips('testable',[['yes','Yes, test now'],['no','No, cannot test']],draft.testable)}</div>
      <div id="receivingCannotTestBox" class="repair-field"><label for="receivingCannotTest">Why testing is not possible</label>
        <div class="repair-quick-reasons">${CANNOT_TEST_REASONS.map(text=>`<button class="repair-quick-chip" type="button" data-receiving-reason="${esc(text)}">${esc(text)}</button>`).join('')}</div>
        <textarea id="receivingCannotTest" class="repair-input" maxlength="2000" placeholder="Example: no display, device will not power on, or customer did not provide the passcode"></textarea></div>
      <div id="receivingTestBox" class="receiving-test-box">
        <div class="repair-field">Test Profile${chips('profile',[['mobile','Phone / Tablet'],['computer','Laptop / Desktop']],draft.profile)}</div>
        <div class="receiving-tests-head"><button type="button" class="repair-action" id="receivingAllPass">Mark all Pass</button></div>
        <div id="receivingTests" class="repair-grid"></div>
      </div>
      <label class="repair-field">Function Test Notes<textarea id="receivingNotes" class="repair-input" maxlength="4000"></textarea></label>
      <label class="receiving-start"><input id="receivingStartRepair" type="checkbox" checked> Start repair after saving (move to Repairing)</label>
      <p id="receivingError" class="receiving-error" role="alert"></p><p id="receivingProgress" role="status" aria-live="polite"></p>
      <footer><button type="button" data-receiving-close>Cancel</button><button id="receivingSave" class="repair-action primary" type="submit">Save receiving record</button></footer>
    </form>`;
    document.body.append(root);
    const find=id=>root.querySelector('#'+id);
    const testNames=()=>options.testItems[draft.profile];
    // The same buttons as the intake function test, so staff tap one answer per item.
    function renderTests(){find('receivingTests').innerHTML=testNames().map(name=>`<div class="test-card"><div class="test-name">${esc(name)}</div><div class="test-options" role="group" aria-label="${esc(name)}" data-test-name="${esc(name)}">${options.testOptionsHtml(name,draft.tests[name]||'')}</div></div>`).join('');}
    function renderTestable(){find('receivingCannotTestBox').hidden=draft.testable!=='no';find('receivingTestBox').hidden=draft.testable==='no';}
    renderTests();renderTestable();
    root.addEventListener('click',event=>{
      if(draft.busy)return;
      const option=event.target.closest('.test-option');
      if(option){draft.tests[option.closest('[data-test-name]').dataset.testName]=option.dataset.value;const group=option.parentElement;group.innerHTML=options.testOptionsHtml(group.dataset.testName,option.dataset.value);group.querySelector('.active').focus();return;}
      const reason=event.target.closest('[data-receiving-reason]');
      if(reason){find('receivingCannotTest').value=reason.dataset.receivingReason;return;}
      const chip=event.target.closest('[data-receiving-choice] [data-value]');
      if(!chip)return;
      const row=chip.parentElement,name=row.dataset.receivingChoice;
      if(draft[name]===chip.dataset.value)return;
      draft[name]=chip.dataset.value;
      row.querySelectorAll('[data-value]').forEach(item=>{item.classList.toggle('active',item===chip);item.setAttribute('aria-pressed',item===chip);});
      if(name==='profile'){draft.tests={};renderTests();}else renderTestable();
    });
    find('receivingAllPass').onclick=()=>{testNames().forEach(name=>{draft.tests[name]=options.testOptions(name)[0];});renderTests();};
    function close(){if(draft.busy)return;root.remove();previousFocus?.focus();}
    root.querySelectorAll('[data-receiving-close]').forEach(button=>button.onclick=close);
    root.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}if(event.key==='Tab'){const focusable=[...root.querySelectorAll('button,input,select,textarea')].filter(e=>!e.disabled&&e.offsetParent);const first=focusable[0],last=focusable.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}});
    function setBusy(value){draft.busy=value;root.querySelectorAll('button,input,select,textarea').forEach(e=>e.disabled=value);}
    const allPhotos=()=>[draft.front,draft.back,...draft.extra].filter(Boolean);
    function renderPhotos(){
      for(const [side,label] of Object.entries(SIDES)){const photo=draft[side],box=root.querySelector(`[data-receiving-side="${side}"]`);
        box.classList.toggle('done',!!photo);
        box.querySelector('.receiving-side-view').innerHTML=photo?`<img src="${esc(photo.data)}" alt="${label} of device">`:`<span>${label} photo required</span>`;
        box.querySelector('button').textContent=`${photo?'Retake':'Take'} ${side} photo`;}
      find('receivingPhotos').innerHTML=draft.extra.map((p,i)=>`<figure><img src="${esc(p.data)}" alt="Extra photo ${i+1}"><button type="button" data-remove-receiving-photo="${i}" ${draft.busy?'disabled':''}>Remove</button></figure>`).join('');
    }
    renderPhotos();
    find('receivingPhotos').onclick=event=>{const button=event.target.closest('[data-remove-receiving-photo]');if(button&&!draft.busy){draft.extra.splice(Number(button.dataset.removeReceivingPhoto),1);renderPhotos();}};
    root.querySelectorAll('[data-take-photo]').forEach(button=>button.onclick=()=>{draft.takingPhoto=button.dataset.takePhoto;find('receivingPhotoInput').click();});
    find('receivingPhotoInput').onchange=async event=>{
      const file=event.target.files[0],target=draft.takingPhoto;if(!file||!target)return;
      find('receivingError').textContent='';setBusy(true);
      try{
        if(target==='extra'&&draft.extra.length>=MAX_EXTRA_PHOTOS)throw new Error(`Add up to ${MAX_EXTRA_PHOTOS} extra photos.`);
        const photo={id:uuid(),name:target==='extra'?(file.name||'Receiving photo.jpg'):`${SIDES[target]} photo.jpg`,data:await imageData(file),uploaded:false};
        if(target==='extra')draft.extra.push(photo);else draft[target]=photo;
      }catch(error){find('receivingError').textContent=error.message;}finally{event.target.value='';setBusy(false);renderPhotos();}
    };
    root.querySelector('form').onsubmit=async event=>{
      event.preventDefault();if(draft.busy)return;
      const canTest=draft.testable==='yes';
      const result=Object.fromEntries(testNames().map(name=>[name,canTest?draft.tests[name]||'':'Not tested']));
      const snapshot={profile:draft.profile,condition_notes:find('receivingCondition').value.trim(),tests:result,cannot_test_reason:canTest?'':find('receivingCannotTest').value.trim(),test_notes:find('receivingNotes').value.trim(),front_photo_id:draft.front?.id,back_photo_id:draft.back?.id};
      const error=find('receivingError');error.textContent='';
      if(!snapshot.condition_notes){error.textContent='Record the device condition at handover.';return;}
      if(!draft.front||!draft.back){error.textContent=!draft.front&&!draft.back?'Take a front photo and a back photo of the device.':`Take a ${draft.front?'back':'front'} photo of the device.`;return;}
      if(canTest&&Object.values(result).some(v=>!v)){error.textContent='Please complete every function test item before continuing.';return;}
      if(!canTest&&!snapshot.cannot_test_reason){error.textContent='Please enter a reason when testing cannot be completed.';return;}
      const photos=allPhotos();
      const start=find('receivingStartRepair').checked;
      setBusy(true);
      try{
        for(let i=0;i<photos.length;i++){const photo=photos[i];if(!photo.uploaded){find('receivingProgress').textContent=`Uploading photo ${i+1} of ${photos.length}…`;await upload(options,photo);renderPhotos();}}
        find('receivingProgress').textContent='Saving receiving record…';
        const data=await request(options,{id:draft.id,snapshot,photo_ids:photos.map(p=>p.id),start_repair:start});
        setBusy(false);close();options.onSaved?.(data.ticket);
      }catch(failure){error.textContent=failure.message||'Could not save. Retry to finish receiving this device.';find('receivingProgress').textContent='Save not confirmed. Uploaded photos are kept; retry with the same details to finish.';setBusy(false);renderPhotos();}
    };
    find('receivingCondition').focus();
  }
  function mount(root,options) {
    if(!root)return;
    root.classList.add('receiving-history');
    async function load(){root.innerHTML='<p>Loading receiving records…</p>';try{const data=await request(options);if(!root.isConnected)return;root.innerHTML=`<header><h3>Device handovers</h3><button type="button" data-refresh-receiving>Refresh</button></header><p>Original intake and earlier photos are preserved in Function, Photos and the signed Repair Card.</p>${data.receivings.length?data.receivings.map(row=>{
      const s=row.snapshot;return `<article class="receiving-record"><h4>${esc(date(row.received_at))} · ${esc(row.received_by)}</h4><p>${row.start_repair?'Received · moved to Repairing':'Received · repair status kept'}</p><p class="receiving-notes"><strong>Condition:</strong> ${esc(s.condition_notes)}</p><dl>${Object.entries(s.tests||{}).map(([name,value])=>`<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${s.cannot_test_reason?`<p class="receiving-notes"><strong>Not tested:</strong> ${esc(s.cannot_test_reason)}</p>`:''}${s.test_notes?`<p class="receiving-notes">${esc(s.test_notes)}</p>`:''}<div class="receiving-photos">${(row.photos||[]).map(photo=>`<figure>${photo.image_url?`<a href="${esc(photo.image_url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(photo.image_url)}" alt="${esc(photo.file_name)}"></a>`:'<p>Photo unavailable. Refresh to retry.</p>'}<figcaption>${photo.id===s.front_photo_id?'Front':photo.id===s.back_photo_id?'Back':esc(photo.file_name)}</figcaption></figure>`).join('')}</div>${!(row.photos||[]).length?`<p><strong>No photos:</strong> ${esc(s.no_photos_reason)}</p>`:''}</article>`;
    }).join(''):'<p>No device handover inspections recorded yet.</p>'}`;
    }catch(error){if(root.isConnected)root.innerHTML=`<p role="alert">${esc(error.message)}</p><button type="button" data-refresh-receiving>Retry</button>`;}}
    root.onclick=event=>{if(event.target.closest('[data-refresh-receiving]'))load();};load();
  }
  window.Techm8RepairReceiving={open,mount};
})();
