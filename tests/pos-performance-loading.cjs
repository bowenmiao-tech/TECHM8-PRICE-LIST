const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{const root=path.resolve(__dirname,'..');const server=http.createServer((req,res)=>{try{const p=new URL(req.url,'http://localhost').pathname;res.setHeader('Content-Type',p.endsWith('.js')?'application/javascript':'text/html');res.end(fs.readFileSync(path.join(root,p)));}catch{res.writeHead(404).end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome',headless:true});try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://**/*',r=>r.abort());await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
 await page.evaluate(()=>{
  window.Techm8StaffAuth.getToken=()=> 'test';
  window.pendingReports=[];
  window.fetch=(url,options)=>new Promise((resolve,reject)=>pendingReports.push({resolve,reject,signal:options.signal}));
  window.reportPayload=net=>({ok:true,totals:{received:net,refunded:0,net,order_count:1},categories:[],payment_totals:[],daily_trend:[],hourly_trend:[]});
 });
 // Latest request wins even when the transport ignores cancellation.
 await page.evaluate(()=>{window.first=loadPerformanceReport();window.second=loadPerformanceReport();pendingReports[1].resolve(Response.json(reportPayload(200)));});
 await page.evaluate(()=>second);
 assert.equal(await page.evaluate(()=>pendingReports[0].signal.aborted),true);
 await page.evaluate(()=>{pendingReports[0].resolve(Response.json(reportPayload(100)));});await page.evaluate(()=>first);
 assert.equal(await page.evaluate(()=>state.performance.totals.net),200);
 assert.equal(await page.evaluate(()=>state.performanceLoading),false);
 // A database timeout ends loading and gives an actionable retry message.
 await page.evaluate(()=>{window.third=loadPerformanceReport();pendingReports[2].resolve(Response.json({ok:false,message:'canceling statement due to statement timeout'},{status:500}));});await page.evaluate(()=>third);
 assert.equal(await page.evaluate(()=>state.performanceLoading),false);
 assert.match(await page.locator('#perfSummary').innerText(),/Press Refresh/);
 // Simulate the actual 20-second timeout without waiting 20 seconds.
 await page.evaluate(()=>{
  window.normalSetTimeout=window.setTimeout;
  window.setTimeout=(fn,ms,...args)=>ms===20000?normalSetTimeout(fn,5,...args):normalSetTimeout(fn,ms,...args);
  window.fetch=(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Timed out','AbortError')),{once:true}));
 });
 await page.evaluate(()=>loadPerformanceReport());
 assert.equal(await page.evaluate(()=>state.performanceLoading),false);
 assert.match(await page.locator('#perfSummary').innerText(),/shorter date range/);
 // Retry recovers and clears the message.
 await page.evaluate(()=>{window.setTimeout=normalSetTimeout;window.fetch=async()=>Response.json(reportPayload(300));return loadPerformanceReport();});
 assert.equal(await page.evaluate(()=>state.performance.totals.net),300);
 assert.equal(await page.evaluate(()=>state.performanceError),'');
 assert.deepEqual(errors,[]);
 console.log('PASS: latest request wins; prior request aborted; database timeout and stalled network exit loading; Refresh retry recovers.');
}finally{await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
