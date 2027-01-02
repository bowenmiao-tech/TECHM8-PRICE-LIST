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
  function open(options) {
    const ticket=options.ticket;
    if(!ticket||ticket.active===false||ticket.closedAt||ticket.cardKind==='memo'||ticket.specialOrder)return;
    document.getElementById('deviceReceivingModal')?.remove();
    const previousFocus=document.activeElement;
    const draft={id:uuid(),photos:[],busy:false,confirmed:false};
    const root=document.createElement('div');root.id='deviceReceivingModal';root.className='modal-backdrop show receiving-modal';root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');root.setAttribute('aria-labelledby','deviceReceivingTitle');
    root.innerHTML=`<form class="receiving-panel" novalidate>
      <header><div><h2 id="deviceReceivingTitle">Receive device · 设备交回</h2><p>${esc(ticket.id)} · ${esc(ticket.title)} · ${esc(ticket.customerName)}</p></div><button type="button" data-receiving-close aria-label="Close receiving inspection">×</button></header>
      <p class="receiving-hint">Save a new inspection for this handover. The original intake, photos and paid deposit stay on the same repair ticket.</p>
      <label class="repair-field">Device type<select id="receivingProfile" class="repair-select"><option value="mobile">Phone / Tablet</option><option value="computer">Laptop / Desktop</option></select></label>
      <label class="repair-field">Condition at this handover *<textarea id="receivingCondition" class="repair-input" maxlength="4000" placeholder="Screen, housing, existing damage, accessories handed over…"></textarea></label>
      <div class="receiving-tests-head"><h3>Function check</h3><button type="button" id="receivingAllPass">Mark all Pass</button><button type="button" id="receivingUntested">Mark remaining Not tested</button></div>
      <div id="receivingTests" class="receiving-tests"></div>
      <label class="repair-field">Reason for items marked Not tested<textarea id="receivingCannotTest" class="repair-input" maxlength="2000" placeholder="For example: no display, cannot power on, or no passcode"></textarea></label>
      <label class="repair-field">Additional test notes<textarea id="receivingNotes" class="repair-input" maxlength="4000"></textarea></label>
      <h3>Photos for this handover</h3><div class="receiving-photo-actions"><button type="button" id="receivingCamera">Take photo</button><button type="button" id="receivingChoosePhotos">Choose photos</button></div>
      <input id="receivingCameraInput" type="file" accept="image/*" capture="environment" hidden><input id="receivingPhotosInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp" multiple hidden>
      <div id="receivingPhotos" class="receiving-photos"></div>
      <label class="repair-field">If no photos are available, explain why<textarea id="receivingNoPhotos" class="repair-input" maxlength="2000"></textarea></label>
      <label class="receiving-start"><input id="receivingStartRepair" type="checkbox" checked> Start repair after saving (move to Repairing)</label>
      <p id="receivingError" class="receiving-error" role="alert"></p><p id="receivingProgress" role="status" aria-live="polite"></p>
      <footer><button type="button" data-receiving-close>Cancel</button><button id="receivingSave" class="repair-action primary" type="submit">Save receiving record</button></footer>
    </form>`;
    document.body.append(root);
    const find=id=>root.querySelector('#'+id);
    find('receivingProfile').value=ticket.intake?.testProfile==='computer'?'computer':'mobile';
    function tests(){const items=options.testItems[find('receivingProfile').value];find('receivingTests').innerHTML=items.map((name,i)=>`<label><span>${esc(name)}</span><select data-receiving-test="${esc(name)}" aria-label="${esc(name)}"><option value="">Choose…</option>${['Pass','Fail','Not tested','N/A'].map(value=>`<option>${value}</option>`).join('')}</select></label>`).join('');}
    tests();find('receivingProfile').onchange=tests;
    find('receivingAllPass').onclick=()=>root.querySelectorAll('[data-receiving-test]').forEach(input=>input.value='Pass');
    find('receivingUntested').onclick=()=>root.querySelectorAll('[data-receiving-test]').forEach(input=>{if(!input.value)input.value='Not tested';});
    function close(){if(draft.busy)return;root.remove();previousFocus?.focus();}
    root.querySelectorAll('[data-receiving-close]').forEach(button=>button.onclick=close);
    root.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}if(event.key==='Tab'){const focusable=[...root.querySelectorAll('button,input,select,textarea')].filter(e=>!e.disabled&&!e.hidden);const first=focusable[0],last=focusable.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}});
    function setBusy(value){draft.busy=value;root.querySelectorAll('button,input,select,textarea').forEach(e=>e.disabled=value);}
    function renderPhotos(){find('receivingPhotos').innerHTML=draft.photos.map((p,i)=>`<figure><img src="${esc(p.data)}" alt="${esc(p.name)}"><figcaption>${esc(p.name)}${p.uploaded?' · Uploaded':''}</figcaption><button type="button" data-remove-receiving-photo="${i}" ${draft.busy?'disabled':''}>Remove</button></figure>`).join('');}
    find('receivingPhotos').onclick=event=>{const button=event.target.closest('[data-remove-receiving-photo]');if(button&&!draft.busy){draft.photos.splice(Number(button.dataset.removeReceivingPhoto),1);renderPhotos();}};
    find('receivingCamera').onclick=()=>find('receivingCameraInput').click();
    find('receivingChoosePhotos').onclick=()=>find('receivingPhotosInput').click();
    async function addPhotos(event){find('receivingError').textContent='';setBusy(true);try{for(const file of event.target.files){if(draft.photos.length>=12)throw new Error('A receiving record can include up to 12 photos.');const data=await imageData(file);draft.photos.push({id:uuid(),name:file.name||'Receiving photo.jpg',data,uploaded:false});renderPhotos();}}catch(error){find('receivingError').textContent=error.message;}finally{event.target.value='';setBusy(false);}}
    find('receivingCameraInput').onchange=addPhotos;find('receivingPhotosInput').onchange=addPhotos;
    root.querySelector('form').onsubmit=async event=>{
      event.preventDefault();if(draft.busy)return;
      const result={};for(const input of root.querySelectorAll('[data-receiving-test]'))result[input.dataset.receivingTest]=input.value;
      const snapshot={profile:find('receivingProfile').value,condition_notes:find('receivingCondition').value.trim(),tests:result,cannot_test_reason:find('receivingCannotTest').value.trim(),test_notes:find('receivingNotes').value.trim(),no_photos_reason:find('receivingNoPhotos').value.trim()};
      const error=find('receivingError');error.textContent='';
      if(!snapshot.condition_notes){error.textContent='Record the device condition at handover.';return;}
      if(Object.values(result).some(v=>!v)){error.textContent='Choose a result for every function test.';return;}
      if(Object.values(result).includes('Not tested')&&!snapshot.cannot_test_reason){error.textContent='Explain why some tests could not be completed.';return;}
      if(!draft.photos.length&&!snapshot.no_photos_reason){error.textContent='Add receiving photos or explain why photos are unavailable.';return;}
      const start=find('receivingStartRepair').checked;
      setBusy(true);
      try{
        for(let i=0;i<draft.photos.length;i++){const photo=draft.photos[i];if(!photo.uploaded){find('receivingProgress').textContent=`Uploading photo ${i+1} of ${draft.photos.length}…`;await upload(options,photo);renderPhotos();}}
        find('receivingProgress').textContent='Saving receiving record…';
        const data=await request(options,{id:draft.id,snapshot,photo_ids:draft.photos.map(p=>p.id),start_repair:start});
        draft.confirmed=true;setBusy(false);close();options.onSaved?.(data.ticket);
      }catch(failure){error.textContent=failure.message||'Could not save. Retry to finish receiving this device.';find('receivingProgress').textContent='Save not confirmed. Uploaded photos are kept; retry with the same details to finish.';setBusy(false);renderPhotos();}
    };
    find('receivingCondition').focus();
  }
  function mount(root,options) {
    if(!root)return;
    root.classList.add('receiving-history');
    async function load(){root.innerHTML='<p>Loading receiving records…</p>';try{const data=await request(options);if(!root.isConnected)return;root.innerHTML=`<header><h3>Device handovers</h3><button type="button" data-refresh-receiving>Refresh</button></header><p>Original intake and earlier photos are preserved in Function, Photos and the signed Repair Card.</p>${data.receivings.length?data.receivings.map(row=>{
      const s=row.snapshot;return `<article class="receiving-record"><h4>${esc(date(row.received_at))} · ${esc(row.received_by)}</h4><p>${row.start_repair?'Received · moved to Repairing':'Received · repair status kept'}</p><p class="receiving-notes"><strong>Condition:</strong> ${esc(s.condition_notes)}</p><dl>${Object.entries(s.tests||{}).map(([name,value])=>`<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${s.cannot_test_reason?`<p class="receiving-notes"><strong>Not tested:</strong> ${esc(s.cannot_test_reason)}</p>`:''}${s.test_notes?`<p class="receiving-notes">${esc(s.test_notes)}</p>`:''}<div class="receiving-photos">${(row.photos||[]).map(photo=>`<figure>${photo.image_url?`<a href="${esc(photo.image_url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(photo.image_url)}" alt="${esc(photo.file_name)}"></a>`:'<p>Photo unavailable. Refresh to retry.</p>'}<figcaption>${esc(photo.file_name)}</figcaption></figure>`).join('')}</div>${!(row.photos||[]).length?`<p><strong>No photos:</strong> ${esc(s.no_photos_reason)}</p>`:''}</article>`;
    }).join(''):'<p>No device handover inspections recorded yet.</p>'}`;
    }catch(error){if(root.isConnected)root.innerHTML=`<p role="alert">${esc(error.message)}</p><button type="button" data-refresh-receiving>Retry</button>`;}}
    root.onclick=event=>{if(event.target.closest('[data-refresh-receiving]'))load();};load();
  }
  window.Techm8RepairReceiving={open,mount};
})();
