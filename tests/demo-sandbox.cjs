const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const root=path.resolve(__dirname,'..');
 const server=http.createServer((req,res)=>{try{const pathname=new URL(req.url,'http://localhost').pathname;res.setHeader('Content-Type',pathname.endsWith('.js')?'application/javascript':'text/html');res.end(fs.readFileSync(path.join(root,pathname)));}catch{res.writeHead(404).end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:process.env.DEMO_TEST_MOBILE?{width:390,height:844}:{width:1440,height:1000}}),errors=[],external=[];page.setDefaultTimeout(12000);
  page.on('pageerror',e=>{errors.push(e.message);console.error('PAGE ERROR',e.message);});
  
  await page.route('**/*',r=>{if(new URL(r.request().url()).hostname!=='127.0.0.1'){external.push(r.request().url());return r.abort();}return r.continue();});
  const base=`http://127.0.0.1:${server.address().port}`;
  await page.goto(base+'/pos.html?dashboard-test');
  await page.evaluate(()=>{localStorage.clear();localStorage.setItem('techm8_staff_session_token','REAL-SESSION-SENTINEL');localStorage.setItem('techm8_pos_customers','REAL-CUSTOMER-SENTINEL');localStorage.setItem('techm8_pos_store_id','toowong');});
  external.length=0;errors.length=0;
  await page.evaluate(()=>{window.Techm8StaffAuth.getProfile=()=>({staff_email:'techm8contact@gmail.com'});setCurrentStore('demo',false);});
  await page.waitForURL('**/demo.html');
  const frame=page.frames().find(f=>f.parentFrame());
  await frame.waitForFunction(()=>document.body.dataset.demoReady==='true',null,{timeout:12000});
  assert.equal(await frame.evaluate(()=>state.storeId),'demo');
  assert.deepEqual(await frame.evaluate(()=>state.allowedStoreIds),['demo']);
  assert.equal(await frame.evaluate(()=>localStorage.getItem('techm8_staff_session_token')),null);
  assert(await frame.evaluate(()=>{try{parent.localStorage.getItem('techm8_staff_session_token');return false;}catch{return true;}}));
  await frame.evaluate(()=>{state.selectedCustomerId='CUS-DEMO-1';els.customerHistoryModal.classList.add('show');openCustomerEdit();});
  await page.waitForTimeout(80);
  await frame.locator('#customerEditFirstName').fill('Sandbox Changed');
  await frame.locator('#customerEditEmail').fill('test@example.invalid');
  await frame.locator('#customerEditAddPhone').click();
  await frame.locator('[data-extra-phone]').fill('0411222333');
  await frame.locator('#customerEditSave').click();
  await frame.waitForFunction(()=>!document.getElementById('customerEditModal').classList.contains('show'));
  assert.equal(await frame.evaluate(()=>Techm8DemoSandbox.read().customers[0].first_name),'Sandbox Changed');
  await frame.evaluate(()=>{state.selectedTicketId='RPR-DEMO-1';openTicketDetailModal('RPR-DEMO-1');});
  await frame.locator('[data-ticket-section="imei"]').click();
  await frame.locator('#ticketDeviceImei').fill('123456789012345');
  await frame.locator('#ticketDeviceIdSave').click();
  await frame.waitForFunction(()=>Techm8DemoSandbox.read().tickets[0].intake.deviceImei==='123456789012345');
  const result=await frame.evaluate(async()=>{
    const product=await fetch('https://fwlronvmgqzkleofriis.supabase.co/functions/v1/pos-products',{method:'PUT',body:JSON.stringify({product_id:900001,store_slug:'demo',pos_category_id:2,quantity:99})}).then(r=>r.json());
    const order={id:'POS-DEMO-TEST',store_id:'demo',store_code:'demo',total:25,amount_paid:25,payment_status:'paid',items:[{product_id:900001,qty:1,sale_price:25}]};
    const saved=await persistPosOrder(order);
    const payment=await fetch('https://demo.invalid/functions/v1/pos-sales-orders?mode=payment-link',{method:'POST',body:'{}'});
    let xhr=false;try{new XMLHttpRequest();}catch{xhr=true;}
    let ws=false;try{new WebSocket('wss://example.com');}catch{ws=true;}
    let parentDenied=false;try{parent.document.body.innerHTML='overwrite';}catch{parentDenied=true;}
    const unknown=await fetch('https://abkjbhmifswfexpjkval.supabase.co/rest/v1/pos_customers',{method:'PATCH',body:'{}'});
    return {product,saved,order,db:Techm8DemoSandbox.read(),payment:payment.status,unknown:unknown.status,xhr,ws,parentDenied,beacon:navigator.sendBeacon('https://example.com','test')};
  });
  assert(result.product.ok);assert(result.saved);assert.equal(result.db.products[0].store_stock.demo,98);
  assert.equal(result.db.orders.length,1);assert(result.order.invoice_number.startsWith('DEMO-'));
  await frame.evaluate(async()=>{closeTicketDetailModal();resetCartState();addToCart(state.products[1].id);await checkout([{method:'Cash',amount:cartTotal()}]);});
  await frame.waitForFunction(()=>Techm8DemoSandbox.read().orders.length===2,null,{timeout:12000});
  assert.equal(await frame.evaluate(()=>Techm8DemoSandbox.read().orders[1].payment_status),'paid');
  await frame.evaluate(()=>{closeReceiptCompleteModal();openTicketDetailModal('RPR-DEMO-1');});
  await frame.locator('#ticketReceiveDevice').click();await frame.locator('#receivingCondition').fill('Local DEMO handover only');await frame.locator('#receivingAllPass').click();for(const side of ['front','back']){await frame.locator(`[data-take-photo="${side}"]`).click();await frame.locator('#receivingPhotoInput').setInputFiles({name:side+'.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')});await frame.locator(`[data-receiving-side="${side}"].done`).waitFor();}await frame.locator('#receivingSave').click();await frame.locator('#deviceReceivingModal').waitFor({state:'detached'});
  assert.equal(await frame.evaluate(()=>Techm8DemoSandbox.read().receivings['RPR-DEMO-1'].length),1);
  assert.equal(result.payment,403);assert.equal(result.unknown,501);assert(result.xhr&&result.ws&&result.parentDenied);assert.equal(result.beacon,false);
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('techm8_demo_sandbox_v1')||'{}')['sandbox-db']);
  const real=await page.evaluate(()=>({token:localStorage.getItem('techm8_staff_session_token'),customers:localStorage.getItem('techm8_pos_customers'),store:localStorage.getItem('techm8_pos_store_id')}));
  assert.deepEqual(real,{token:'REAL-SESSION-SENTINEL',customers:'REAL-CUSTOMER-SENTINEL',store:'toowong'});
  assert.deepEqual(external,[],'Sandbox attempted external network requests');
  assert.deepEqual(errors,[]);
  await page.reload();const restored=page.frames().find(f=>f.parentFrame());await restored.waitForFunction(()=>document.body.dataset.demoReady==='true');
  assert.equal(await restored.evaluate(()=>state.customers[0].first_name),'Sandbox Changed');
  assert.equal(await restored.evaluate(()=>state.repairTickets[0].intake.deviceImei),'123456789012345');
  await restored.evaluate(()=>{closeReceiptCompleteModal();setActiveView('products');});
  await restored.evaluate(()=>document.fonts.ready);
  await page.waitForTimeout(300);
  assert.equal(await restored.evaluate(()=>[...document.fonts].every(f=>f.status==='loaded')),true);
  await page.screenshot({path:path.join(root,process.env.DEMO_TEST_MOBILE?'outputs/demo-sandbox-mobile.png':'outputs/demo-sandbox.png')});
  page.once('dialog',d=>d.accept());await page.locator('#reset').click();
  await page.waitForTimeout(200);const reset=page.frames().find(f=>f.parentFrame());await reset.waitForFunction(()=>document.body.dataset.demoReady==='true');
  assert.equal(await reset.evaluate(()=>state.customers[0].first_name),'Demo');
  assert.equal(await page.evaluate(()=>localStorage.getItem('techm8_pos_customers')),'REAL-CUSTOMER-SENTINEL');
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  await page.goto(base+'/pos.html?dashboard-test');
  await page.evaluate(()=>{window.Techm8StaffAuth.getProfile=()=>({staff_email:'staff@example.invalid'});});
  assert.equal(await page.evaluate(()=>setCurrentStore('demo',false)),false);
  await page.evaluate(()=>{
    window.Techm8StaffAuth.getProfile=()=>({staff_email:'techm8contact@gmail.com'});
    localStorage.setItem('techm8_pos_store_id','demo');
    localStorage.setItem('techm8_pos_active_shift',JSON.stringify({id:'LEGACY-DEMO',storeId:'demo',date:brisbaneDateIso(),status:'open'}));
    localStorage.setItem('techm8_pos_verified_staff_context',JSON.stringify({storeId:'demo'}));
    setCurrentStore('demo',false);
  });
  await page.waitForURL('**/demo.html');
  assert.equal(await page.evaluate(()=>localStorage.getItem('techm8_pos_store_id')),null);
  assert.equal(await page.evaluate(()=>localStorage.getItem('techm8_pos_active_shift')),null);
  assert.equal(await page.evaluate(()=>localStorage.getItem('techm8_pos_customers')),'REAL-CUSTOMER-SENTINEL');
  console.log('PASS: opaque origin; no production credentials/storage; customer and repair edits; stock and sales; blocked delivery/network APIs; persisted reload; reset preserves real data; zero external requests.');
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
