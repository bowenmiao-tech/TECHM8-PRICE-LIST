// All video pixels come from Playwright's Chrome screencast stream.
// WebCodecs transcodes the stream. No re-drawing or generation of POS screens.
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const webm=require('./webm.cjs');
const viewport={width:1440,height:900};
const root=path.join(__dirname,'../..');
const dir=path.join(root,'assets/pos-training');
const work=path.join(root,'.runtime/recording');
const origin='http://127.0.0.1';
const read=name=>fs.readFileSync(path.join(root,name));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function encoder(page){
  await page.goto(origin+'/codec');
  await page.evaluate(({width,height})=>{
    window.chunks=[];
    const enc=new VideoEncoder({
      output(c){
        const data=new Uint8Array(c.byteLength);
        c.copyTo(data);
        let bytes='';
        for(let i=0;i<data.length;i+=16384) bytes+=String.fromCharCode(...data.subarray(i,i+16384));
        chunks.push({at:c.timestamp/1000,key:c.type==='key',b64:btoa(bytes)});
      },
      error(e){window.codecFailure=e.message}
    });
    enc.configure({codec:'vp8',width,height,bitrate:4500000,framerate:24,latencyMode:'realtime',hardwareAcceleration:'prefer-software'});
    window.transcode=async frames=>{
      for(const {at,key,jpeg} of frames){
        const img=await createImageBitmap(new Blob([Uint8Array.from(atob(jpeg),x=>x.charCodeAt(0))],{type:'image/jpeg'}));
        if(img.width!==width||img.height!==height)throw Error('Unexpected viewport');
        const frame=new VideoFrame(img,{timestamp:at*1000});
        enc.encode(frame,{keyFrame:key});
        frame.close();
        img.close();
        if(enc.encodeQueueSize>5)await enc.flush();
      }
      await enc.flush();
      if(window.codecFailure)throw Error(codecFailure);
      return chunks.splice(0);
    };
  },viewport);
}

async function mux(page,frames,duration) {
  const output=[];
  await encoder(page);
  let last=-3000;
  for(let i=0;i<frames.length;i+=10){
    const data=frames.slice(i,i+10).map(({at,data})=>{
      const key=at-last>=2000;
      if(key)last=at;
      return {at,key,jpeg:data.toString('base64')};
    });
    const chunks=await page.evaluate(batch=>window.transcode(batch),data);
    for(const c of chunks)output.push({at:c.at,cue:c.key,data:Buffer.from(c.b64,'base64')});
  }
  assert(output.length>5 && output[0].at===0 && output[0].cue,'No video captured');
  assert(output.every((f,i)=>f.at<duration && (!i||f.at>output[i-1].at)),'Bad timing');
  return webm(output,duration,viewport.width,viewport.height);
}
async function verify(page,buffer,duration){
  const result=await page.evaluate(async base64=>{
    const v=document.createElement('video');
    v.muted=true;
    document.body.append(v);
    const frameAt=at=>new Promise((resolve,reject)=>{
      const t=setTimeout(()=>reject(Error('Playback timeout')),8000);
      v.onerror=()=>reject(Error(v.error?.message||'Cannot play'));
      v.onseeked=()=>{clearTimeout(t);resolve()};
      v.currentTime=at;
    });
    const ready=new Promise((resolve,reject)=>{
      v.onloadeddata=resolve;
      v.onerror=()=>reject(Error(v.error?.message||'Decode failed'));
      setTimeout(()=>reject(Error('Loading timeout')),8000);
    });
    const bytes=Uint8Array.from(atob(base64),x=>x.charCodeAt(0));
    v.src=URL.createObjectURL(new Blob([bytes],{type:'video/webm'}));
    await ready;
    await frameAt(v.duration/2);
    await frameAt(v.duration-0.3);
    return [v.videoWidth,v.videoHeight,v.duration];
  },buffer.toString('base64'));
  assert.equal(result[0],viewport.width);assert.equal(result[1],viewport.height);
  assert(Math.abs(result[2]-duration/1000)<.1);
}
async function localOnly(route) {
  const url=new URL(route.request().url());
  const name=url.pathname.slice(1);
  if(url.origin===origin && /^assets\/pos-training\/(player\.(js|css)|(checks|courses)\.js)$/.test(name))
    return route.fulfill({body:read(name),contentType:name.endsWith('.css')?'text/css':'application/javascript'});
  // The existing Receive Stock page uses public UI libraries. No POS data is sent.
  if(['https://unpkg.com/element-ui/lib/theme-chalk/index.css','https://cdn.jsdelivr.net/npm/vue@2/dist/vue.js','https://unpkg.com/element-ui/lib/index.js'].includes(url.href)){
    try {
      const response=await route.fetch({timeout:12000,headers:{'accept':'*/*'}});
      return route.fulfill({response});
    }catch{return route.abort()}
  }
  if(url.origin===origin && /^assets\/pos-training\/[a-z-]+\.(webm|jpg)$/.test(name) && fs.existsSync(path.join(root,name)))
    return route.fulfill({body:read(name),contentType:name.endsWith('jpg')?'image/jpeg':'video/webm'});
  if(url.origin===origin && name==='codec')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline encoder</title><body></body>'});
  if(url.origin===origin && /^(demo|pos|pos-close|staff-documents|daily-report|problem-solving)\.html$/.test(name)){
    const body=read(name).toString().replace(/<link[^>]+rel="preconnect"[^>]*>/g,'');
    return route.fulfill({contentType:'text/html',body});
  }
  if(url.origin===origin && name==='staff-auth.js')return route.fulfill({contentType:'application/javascript',body:read('scripts/pos-training/fixture-auth.js')});
  if(url.origin===origin && name==='supabase-config.js')return route.fulfill({contentType:'application/javascript',body:"window.TECHM8_SUPABASE={url:'https://demo.invalid',anonKey:'TEST'}"});
  if(url.origin===origin && /^(vendor\/)?[a-z0-9.-]+\.(js|css)$/.test(name) && fs.existsSync(path.join(root,name))){
    return route.fulfill({body:read(name),contentType:name.endsWith('.css')?'text/css':'application/javascript'});
  }
  if(name.endsWith('/bootstrap-icons.min.css'))return route.fulfill({contentType:'text/css',body:read('sandbox/vendor/bootstrap-icons.min.css').toString().replace(/@font-face\{[^}]*\}/,'@font-face{font-family:bootstrap-icons;src:url(data:font/woff2;base64,'+read('sandbox/vendor/bootstrap-icons.woff2').toString('base64')+') format("woff2")}')});
  if(url.origin===origin && name==='data.json')return route.fulfill({json:[{brand:'Apple',model:'iPhone 15 Pro',issue:'Inspection',price:'49',time:'30 min'}]});
  if(url.origin===origin && name==='apple_a_model_map.json')return route.fulfill({json:{iphone:{}}});
  if(url.hostname==='demo.invalid' || name.includes('functions/v1/'))return route.fulfill({json:{ok:true,updates:[],writable:true,signatures:[],cards:[],orders:[],devices:[],transfers:[],bookings:[{booking_code:'B-1',device_model:'Demo Phone',customer_name:'Alex Demo',phone:'0400000000',email:'alex@example.invalid',preferred_contact_method:'Phone',status:'New',issue_description:'Screen',created_at:new Date().toISOString()}],payment_links:[],read_keys:[],completed_keys:[]}});
  return route.abort();
}

async function record(browser,lesson) {
  const context=await browser.newContext({viewport,serviceWorkers:'block',acceptDownloads:false,timezoneId:'Australia/Brisbane'});
  await context.route('**/*',localOnly);
  const page=await context.newPage();
  page.setDefaultTimeout(5200);
  page.on('dialog',d=>d.dismiss());
  page.on('pageerror',err=>{if(!err.message.includes('serviceWorker'))console.warn(lesson.id,err.message.slice(0,160))});
  const frames=[],steps=[];
  let start=0, mouse=[60,90],f=page;
  const elapsed=()=>Math.round(performance.now()-start);
  const $=s=>typeof s==='string'?f.locator(s).first():s;
  async function focus(s) {
    const loc=$(s);
    await loc.waitFor({state:'visible'});
    await loc.scrollIntoViewIfNeeded();
    const b=await loc.boundingBox();
    assert(b,'Control is not visible: '+s);
    const x=b.x+b.width*.48,y=b.y+b.height*.52;
    await page.mouse.move(x,y,{steps:Math.min(18,Math.ceil(Math.hypot(x-mouse[0],y-mouse[1])/44)+2)});
    mouse=[x,y];
    await wait(280);
    return loc;
  }
  async function click(s) {const l=await focus(s);await l.click({delay:120});await wait(420)}
  async function type(s,value) {
    const l=await focus(s);await l.click();await l.fill('');
    await l.pressSequentially(value,{delay:100});await wait(410);
  }
  async function pick(s,value){
    const l=await focus(s);await l.selectOption(value);await wait(630);
  }
  async function step(en,cn,...actions){
    const at=steps.length?elapsed():0;
    steps.push({at:at/1000,en,cn});
    console.log('  '+lesson.id+' '+steps.length+'. '+en);
    await wait(350);
    for(const a of actions){
      if(typeof a==='function')await a();
      else if(a.startsWith('~'))await focus(a.slice(1));
      else await click(a);
    }
    await wait(Math.max(1300,en.split(' ').length*330-(elapsed()-at)));
  }
  try{
    const demo=lesson.mode==='demo';
    await page.goto(origin+(demo?'/demo.html?practice=1':'/pos.html?'+(lesson.query||'dashboard-test')),{waitUntil:'domcontentloaded'});
    if(demo){
      await page.locator('#demo').waitFor();
      f=page.frameLocator('#demo');
      await f.locator('body[data-demo-ready=true]').waitFor();
    } else if(!lesson.query?.includes('transfer-test')) {
      await page.locator('body[data-dashboard-test-ready=true]').waitFor();
    }
    const kit={page,scope:()=>f,within:s=>{f=s?page.frameLocator(s):page},$,click,type,pick,focus,wait,step};
    if(lesson.setup)await lesson.setup(kit);
    await page.evaluate(()=>document.fonts.ready);
    if(demo)await f.locator('body').evaluate(async()=>{
      await document.fonts.ready;
      if(getComputedStyle(document.querySelector('#repairNavBtn i'),'::before').content==='none')throw Error('Missing navigation icons');
    });
    // Chrome omits the OS pointer. Track actual pointer events in each document.
    for(const frame of page.frames()){
      if((demo || lesson.id==='report'||lesson.id==='close') && frame===page.mainFrame())continue;
      await frame.evaluate(()=>{
        const tip=document.createElement('div');
        tip.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;width:34px;height:34px;display:none;border:3px solid #ff8300;background:#ff9f261f;border-radius:100%;box-shadow:0 0 0 2px white;transform:translate(-50%,-50%)';
        document.body.append(tip);
        document.addEventListener('pointermove',e=>Object.assign(tip.style,{display:'block',left:e.clientX+'px',top:e.clientY+'px'}),true);
        document.addEventListener('pointerdown',()=>tip.style.background='#ff8300a6',true);
        document.addEventListener('pointerup',()=>tip.style.background='#ff9f261f',true);
        document.addEventListener('pointerout',e=>{if(!e.relatedTarget)tip.style.display='none'},true);
      });
    }
    await wait(500);
    const cover=await page.screenshot({type:'jpeg',quality:90});
    start=performance.now();
    await page.screencast.start({size:viewport,quality:92,onFrame:({data})=>{
      const at=frames.length?elapsed():0;
      if(!frames.length||at-frames.at(-1).at>=40)frames.push({at,data});
    }});
    await wait(550);
    await lesson.run(kit);
    await wait(1300);
    await page.screencast.stop();
    const duration=elapsed()+100;
    assert(frames.length>8,'No motion captured');
    const enc=await context.newPage();
    const bytes=await mux(enc,frames,duration);
    await verify(enc,bytes,duration);
    fs.writeFileSync(path.join(dir,lesson.id+'.jpg'),cover);
    fs.writeFileSync(path.join(dir,lesson.id+'.webm'),bytes);
    const {id,group,title,zh}=lesson;
    return {id,group,title,zh,seconds:duration/1000,steps,source:'pos-screencast',revision:lesson.revision||2};
  }catch(err){
    await page.screenshot({path:path.join(work,lesson.id+'-error.jpg')}).catch(()=>{});
    throw err;
  }finally{await context.close()}
}
module.exports={record,dir,work};
