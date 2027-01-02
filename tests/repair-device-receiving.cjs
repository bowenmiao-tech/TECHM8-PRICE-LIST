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
   if(b.file_name==='back.png'&&photoFail){photoFail=false;return route.fulfill({status:500,json:{ok:false,message:'Test photo upload failed'}});}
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
 assert.match(await page.locator('#receivingError').innerText(),/condition/);assert.equal(saves.length,0);
 await page.locator('#receivingCondition').fill('Returned with cracked front glass <img src=x onerror=alert(1)>');
 await page.locator('#receivingAllPass').click();await page.locator('[data-receiving-test]').first().selectOption('Not tested');
 await page.locator('#receivingSave').click();assert.match(await page.locator('#receivingError').innerText(),/why some tests/);
 await page.locator('#receivingCannotTest').fill('Front glass is damaged');
 await page.locator('#receivingSave').click();assert.match(await page.locator('#receivingError').innerText(),/photos/);
 const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=8;c.height=8;c.getContext('2d').fillRect(0,0,8,8);return c.toDataURL('image/png').split(',')[1];});
 await page.locator('#receivingPhotosInput').setInputFiles([{name:'front.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')},{name:'back.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')}]);
 await page.waitForFunction(()=>document.querySelectorAll('#receivingPhotos figure').length===2&&!document.getElementById('receivingSave').disabled);
 await page.evaluate(()=>document.querySelector('.receiving-panel').scrollTop=0);
 await page.screenshot({path:path.join(root,process.env.RECEIVING_MOBILE?'outputs/device-receiving-mobile.png':'outputs/device-receiving-desktop.png')});
 await page.locator('#receivingSave').click();await page.locator('#receivingError').getByText('Test photo upload failed').waitFor();
 assert.equal(uploads.length,2);assert.equal(saves.length,0);assert.equal(await page.evaluate(()=>state.repairTickets[0].deviceInStore),false);
 await page.locator('#receivingSave').click();await page.locator('#receivingError').getByText('Test receiving save failed').waitFor();
 assert.equal(uploads.length,3);assert.equal(uploads[1].id,uploads[2].id,'Photo retry ID changed');assert.equal(saves.length,1);
 await page.locator('#receivingSave').click();await page.locator('#deviceReceivingModal').waitFor({state:'detached'});
 assert.equal(uploads.length,3,'Already uploaded photo sent again');assert.equal(saves.length,2);assert.equal(saves[0].id,saves[1].id,'Save retry ID changed');assert.equal(records.length,2);
 const saved=await page.evaluate(()=>state.repairTickets[0]);assert.equal(saved.deviceInStore,true);assert.equal(saved.status,'repairing');assert.equal(saved.depositPaid,50);assert.equal(saved.balanceDue,199);assert.deepEqual(saved.intake,ticket.intake);assert.deepEqual(saved.invoiceHistory,ticket.invoiceHistory);
 await page.locator('#ticketReceivingHistory .receiving-record').first().waitFor();assert.equal(await page.locator('.receiving-record').count(),2);assert.match(await page.locator('#ticketReceivingHistory').innerText(),/Previous handover condition/);assert.match(await page.locator('#ticketReceivingHistory').innerText(),/Verified Staff/);assert.equal(await page.locator('#ticketReceivingHistory img').count(),2);
 await page.locator('[data-ticket-section="function"]').click();assert.match(await page.locator('.ticket-detail-content').innerText(),/Original display/i);
 // Save a second handover without changing the workflow state.
 ticket.status='waiting_approval';
 await page.evaluate(()=>{state.repairTickets[0].status='waiting_approval';renderTicketDetailModal();});
 await page.locator('#ticketReceiveDevice').click();await page.locator('#receivingProfile').selectOption('computer');
 assert.equal(await page.locator('[data-receiving-test]').count(),17);
 await page.locator('#receivingCondition').fill('Second handover, laptop inspection');await page.locator('#receivingUntested').click();await page.locator('#receivingCannotTest').fill('No power');await page.locator('#receivingNoPhotos').fill('Camera unavailable');await page.locator('#receivingStartRepair').uncheck();
 await page.locator('#receivingSave').click();await page.locator('#deviceReceivingModal').waitFor({state:'detached'});
 assert.equal(saves.at(-1).start_repair,false);assert.equal(records.length,3);assert.equal(saves.at(-1).snapshot.profile,'computer');assert.equal(await page.evaluate(()=>state.repairTickets[0].status),'waiting_approval');
 // Deleted, memo and completed cards cannot start a new receiving inspection.
 await page.evaluate(()=>{state.repairTickets[0].closedAt=new Date().toISOString();renderTicketDetailModal();});assert.equal(await page.locator('#ticketReceiveDevice').count(),0);
 assert.deepEqual(errors,[]);
 console.log('PASS: validation; photos fail/retry; save fail/retry; stable IDs; deposit/intake/invoices preserved; appended history and photos; mobile/computer tests; keep-state option; closed guard.');
}finally{await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
