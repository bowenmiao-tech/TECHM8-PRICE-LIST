const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{const root=path.resolve(__dirname,'..');const server=http.createServer((req,res)=>{try{const p=new URL(req.url,'http://localhost').pathname;res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(path.join(root,p)));}catch{res.writeHead(404).end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome',headless:true});try{
 const page=await browser.newPage({viewport:process.env.RECEIVING_MOBILE?{width:390,height:844}:{width:1440,height:1000}});page.setDefaultTimeout(15000);
 const errors=[],uploads=[],saves=[];let photoFail=true,saveFail=true;
 page.on('pageerror',e=>errors.push(e.message));
 const ticket={id:'RPR-RETURN',title:'iPhone 15 repair',issue:'Screen replacement',store_id:'toowong',status:'need_to_order',active:true,deviceInStore:false,cardKind:'repair',price:'249',basePrice:249,paymentStatus:'deposit',depositPaid:50,balanceDue:199,baseInvoiced:true,jobs:[],invoiceHistory:[{orderId:'POS-DEPOSIT',invoiceNumber:100,total:249,amountPaid:50,balanceDue:199,paymentStatus:'deposit',lines:[{name:'Screen replacement',amount:249}]}],intake:{testProfile:'mobile',tests:{'Original display':'Pass'},deviceNotes:'Original condition',password:'1234'},activity:[]};
 const records=[{id:'old',received_by:'Original Staff',received_at:'2026-12-01T01:00:00Z',snapshot:{condition_notes:'Previous handover condition',tests:{Display:'Pass'},no_photos_reason:'Original record'},photos:[]}];
 await page.route('https://**/*',async route=>{const req=route.request();const url=new URL(req.url());
  if(url.pathname.endsWith('/pos-repair-updates')){
   if(req.method()==='GET')return route.fulfill({json:{ok:true,writable:true,updates:[]}});
   const b=req.postDataJSON();uploads.push(b);
   if(b.file_name==='Back photo.jpg'&&photoFail){photoFail=false;return route.fulfill({status:500,json:{ok:false,message:'Test photo upload failed'}});}
   return route.fulfill({json:{ok:true,id:b.id}});
  }
  if(url.pathname.endsWith('/pos-repair-receiving')){
   if(req.method()==='GET')return route.fulfill({json:{ok:true,receivings:records,writable:true}});
   const b=req.postDataJSON();saves.push(b);
   if(saveFail){saveFail=false;return route.fulfill({status:500,json:{ok:false,message:'Test receiving save failed'}});}
   if(!records.some(r=>r.id===b.id))records.unshift({id:b.id,received_by:'Verified Staff',received_at:new Date().toISOString(),snapshot:b.snapshot,start_repair:b.start_repair,photos:b.photo_ids.map(id=>({id,file_name:uploads.find(p=>p.id===id).file_name,image_url:uploads.find(p=>p.id===id).data_url}))});
   ticket.deviceInStore=true;if(b.start_repair)ticket.status='repairing';
   return route.fulfill({json:{ok:true,id:b.id,ticket}});
  }
  return route.abort();
 });
 await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
 await page.evaluate(t=>{window.Techm8StaffAuth.getToken=()=> 'test';state.storeId='toowong';state.selectedStaffName='Bowen';state.repairTickets=[normalizeRepairTicket(t)];openTicketDetailModal(t.id);},ticket);
 await page.locator('#ticketReceiveDevice').click();await page.locator('#receivingSave').click();
 assert.match(await page.locator('#receivingError').innerText(),/photo/,'Condition is optional');assert.equal(saves.length,0);
 await page.locator('#receivingCondition').fill('Returned with cracked front glass <img src=x onerror=alert(1)>');
 const modal=page.locator('#deviceReceivingModal');
 assert.doesNotMatch(await modal.innerText(),/[\u4e00-\u9fff]/,'English only');assert.equal(await modal.locator('select').count(),0,'No dropdowns');
 const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=8;c.height=8;c.getContext('2d').fillRect(0,0,8,8);return c.toDataURL('image/png').split(',')[1];});
 const take=async(side,name)=>{await modal.locator(`[data-take-photo="${side}"]`).click();await page.locator('#receivingPhotoInput').setInputFiles({name,mimeType:'image/png',buffer:Buffer.from(image,'base64')});await page.waitForFunction(()=>!document.getElementById('receivingSave').disabled);};
 const save=()=>page.locator('#receivingSave').click(),error=()=>page.locator('#receivingError').innerText();
 // Both photos are required, one at a time, with no way to explain them away.
 await save();assert.match(await error(),/front photo and a back photo/);
 await take('extra','box.png');await save();assert.match(await error(),/front photo and a back photo/,'Extra photo counted as front or back');
 await take('front','a.png');await save();assert.match(await error(),/Take a back photo/);
 await take('back','b.png');assert.equal(await modal.locator('.receiving-side.done').count(),2);
 // Same answers as the intake test: Pass / Fail / N/A, and Yes / No for accessories.
 await save();assert.match(await error(),/complete every function test/);
 const card=name=>modal.locator(`[data-test-name="${name}"]`);
 assert.deepEqual(await card('Touch glass intact').locator('button').allInnerTexts(),['Pass','Fail','N/A']);
 assert.deepEqual(await card('Case and accessories present').locator('button').allInnerTexts(),['Yes','No']);
 await page.locator('#receivingAllPass').click();await card('Touch glass intact').getByText('Fail').click();
 assert.equal(await card('Touch glass intact').locator('.active.fail').innerText(),'Fail');
 assert.equal(await modal.locator('.test-option.active').count(),24);
 await page.evaluate(()=>document.querySelector('.receiving-panel').scrollTop=520);
 await page.screenshot({path:path.join(root,process.env.RECEIVING_MOBILE?'outputs/device-receiving-tests-mobile.png':'outputs/device-receiving-tests-desktop.png')});
 await page.evaluate(()=>document.querySelector('.receiving-panel').scrollTop=0);
 await page.screenshot({path:path.join(root,process.env.RECEIVING_MOBILE?'outputs/device-receiving-mobile.png':'outputs/device-receiving-desktop.png')});
 await page.locator('#receivingSave').click();await page.locator('#receivingError').getByText('Test photo upload failed').waitFor();
 assert.equal(uploads.length,2);assert.equal(saves.length,0);assert.equal(await page.evaluate(()=>state.repairTickets[0].deviceInStore),false);
 await page.locator('#receivingSave').click();await page.locator('#receivingError').getByText('Test receiving save failed').waitFor();
 assert.equal(uploads.length,4);assert.equal(uploads[1].id,uploads[2].id,'Photo retry ID changed');assert.equal(saves.length,1);
 await page.locator('#receivingSave').click();await page.locator('#deviceReceivingModal').waitFor({state:'detached'});
 assert.equal(uploads.length,4,'Already uploaded photo sent again');assert.equal(saves.length,2);assert.equal(saves[0].id,saves[1].id,'Save retry ID changed');assert.equal(records.length,2);
 const saved=await page.evaluate(()=>state.repairTickets[0]);assert.equal(saved.deviceInStore,true);assert.equal(saved.status,'repairing');assert.equal(saved.depositPaid,50);assert.equal(saved.balanceDue,199);assert.deepEqual(saved.intake,ticket.intake);assert.deepEqual(saved.invoiceHistory,ticket.invoiceHistory);
 await page.locator('#ticketReceivingHistory .receiving-record').first().waitFor();assert.equal(await page.locator('.receiving-record').count(),2);assert.match(await page.locator('#ticketReceivingHistory').innerText(),/Previous handover condition/);assert.match(await page.locator('#ticketReceivingHistory').innerText(),/Verified Staff/);assert.equal(await page.locator('#ticketReceivingHistory img').count(),3);assert.deepEqual(await page.locator('#ticketReceivingHistory figcaption').allInnerTexts(),['Front','Back','box.png']);assert.equal(saves[1].snapshot.tests['Touch glass intact'],'Fail');assert.equal(saves[1].snapshot.tests['Case and accessories present'],'Yes');assert.equal(saves[1].snapshot.front_photo_id,saves[1].photo_ids[0]);assert.equal(saves[1].snapshot.back_photo_id,saves[1].photo_ids[1]);
 await page.locator('[data-ticket-section="function"]').click();assert.match(await page.locator('.ticket-detail-content').innerText(),/Original display/i);
 // Save a second handover without changing the workflow state.
 ticket.status='waiting_approval';
 await page.evaluate(()=>{state.repairTickets[0].status='waiting_approval';renderTicketDetailModal();});
 await page.locator('#ticketReceiveDevice').click();await modal.getByText('Laptop / Desktop').click();
 assert.equal(await modal.locator('[data-test-name]').count(),17);
 await take('front','a.png');await take('back','b.png');await modal.getByText('No, cannot test').click();assert.equal(await modal.locator('.test-card').first().isVisible(),false);await save();assert.match(await error(),/reason when testing/);await modal.getByRole('button',{name:'Device will not power on'}).click();await page.locator('#receivingStartRepair').uncheck();
 await page.locator('#receivingSave').click();await page.locator('#deviceReceivingModal').waitFor({state:'detached'});
 assert.equal(saves.at(-1).start_repair,false);assert.equal(saves.at(-1).snapshot.condition_notes,'');await page.waitForFunction(()=>document.querySelectorAll('.receiving-record').length===3);assert.doesNotMatch(await page.locator('.receiving-record').first().innerText(),/Condition:/);assert.equal(records.length,3);assert.equal(saves.at(-1).snapshot.profile,'computer');assert.equal(saves.at(-1).snapshot.cannot_test_reason,'Device will not power on');assert(Object.values(saves.at(-1).snapshot.tests).every(v=>v==='Not tested'));assert.equal(await page.evaluate(()=>state.repairTickets[0].status),'waiting_approval');
 // Deleted, memo and completed cards cannot start a new receiving inspection.
 await page.evaluate(()=>{state.repairTickets[0].closedAt=new Date().toISOString();renderTicketDetailModal();});assert.equal(await page.locator('#ticketReceiveDevice').count(),0);
 assert.deepEqual(errors,[]);
 console.log('PASS: validation; photos fail/retry; save fail/retry; stable IDs; deposit/intake/invoices preserved; appended history and photos; mobile/computer tests; keep-state option; closed guard.');
}finally{await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
