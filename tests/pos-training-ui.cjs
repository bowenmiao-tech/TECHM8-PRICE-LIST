// Offline DOM test with linkedom. Media timing is simulated.
const {parseHTML}=require('linkedom');
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const {window}=parseHTML(fs.readFileSync(path.join(root,'problem-solving.html'),'utf8'));
const {document}=window;
const $=id=>document.getElementById(id);
const video=$('trainingVideo');
let paused=true;
video.pause=()=>{paused=true};
video.play=async()=>{paused=false};
video.currentTime=0;
const cc={mode:'disabled',cues:[],addCue(c){this.cues.push(c)},removeCue(c){this.cues.splice(this.cues.indexOf(c),1)}};
video.addTextTrack=()=>cc;
window.VTTCue=class {constructor(start,end,text){Object.assign(this,{start,end,text})}};
window.HTMLElement.prototype.scrollIntoView=()=>{};
for(const id of ['lessonFilter','trainingLanguage']){
 Object.defineProperty($(id),'value',{value:id==='lessonFilter'?'':'en',writable:true});
}
function Option(name,value){const o=document.createElement('option');o.textContent=name;o.value=value;return o;}
const ctx=vm.createContext({window,document,Option,console});
const load=name=>vm.runInContext(fs.readFileSync(path.join(root,'assets/pos-training',name+'.js'),'utf8'),ctx);
load('checks');load('search');load('player');
window.initPosTraining();
assert.equal($('training').hidden,true);
assert.equal($('repairGuides').hidden,false);
assert.equal(document.querySelectorAll('.guide-row').length,6);
assert(!video.src);
$('trainingBtn').click();
const scripts=()=>document.head.querySelectorAll('script[src*="courses.js"]');
assert.equal(scripts().length,1);
scripts()[0].onerror();
$('trainingStatus').lastChild.click();
window.posCourses=[];
scripts()[0].onload();
assert($('trainingStatus').textContent.includes('No screen recordings'));
$('trainingBtn').click();
load('courses');
scripts()[0].onload();
assert.equal($('trainingLayout').hidden,false);
assert.equal($('repairGuides').hidden,true);
const {posCourses}=window;
assert.equal($('lessonList').querySelectorAll('h4').length,new Set(posCourses.map(l=>l.group[0])).size);
assert.equal($('lessonList').querySelectorAll('[data-lesson]').length,posCourses.length);
assert($('previousLesson').disabled);
let count=0;
for (const [i,l] of posCourses.entries()){
 if (i) $('nextLesson').click();
 assert.equal(cc.cues.length,l.steps.length);
 assert.equal(cc.cues.at(-1).end,l.seconds);
 assert.equal(cc.cues[0].text,l.steps[0].en);
 assert.equal(video.src,'./assets/pos-training/'+l.id+'.webm');
 $('lessonCheck').querySelector('button').click();
 assert.equal(video.currentTime,l.steps[window.posChecks[l.id][0]-1].at);
 assert.equal($('lessonSteps').children.length,l.steps.length);
 for (const [k,step] of l.steps.entries()){
   $('lessonSteps').children[k].click();count++;
   assert.equal(video.currentTime,step.at);
   assert($('currentInstruction').textContent.includes(step.en));
   video.currentTime=step.at+.9;
   video.ontimeupdate();
   assert.equal($('lessonSteps').children[k].getAttribute('aria-current'),'step');
 }
}
assert($('nextLesson').disabled);
$('previousLesson').click();
assert(video.src.endsWith(posCourses.at(-2).id+'.webm'));
const search=q=>{$('lessonSearch').value=q;$('lessonSearch').oninput()};
const cases=[
  ['怎么补尾款','deposit',4],['depoist','deposit',2],['退钱','refund',1],['退款','refund',1],
  ['refnud','refund',1],['ReCiEpT','sale',6],['reprint receipt','invoice',3],['重打小票','invoice',3],
  ['更改付款方式','invoice',4],['保修','invoice',5],['split paymnt','split',3],['cash and card','split',3],
  ['维修 备注','board',5],['修改客户资料','customer',5],['customer history','customer',4],
  ['stock transfer','dispatch',1],['检测费抵扣','credit',4],['怎么收定金','deposit',2],
  ['怎么发付款链接','link',2],['屏幕盘点','parts',4],['工时','report',4],['刷卡','sale',5],
  ['签名','sign',5],['换货','exchange',1],['找零','split',2],['待取机','pickup',4],
  ['如何用现金付款','split',2],['维修单签字','sign',5],['收现金','split',2],['重开小票','invoice',3],
  ['预约','inbox',3],['报价','quote',1],['查小票','invoice',1],['盘点','stocktake',1]
];
for(const [query,id,n] of cases){
  search(query);
  const best=$('lessonList').querySelector('[data-lesson]');
  assert.equal(best?.dataset.lesson,id,query);
  assert.equal(best.dataset.step,String(n),query);
  best.click();
  assert.equal(video.currentTime,posCourses.find(l=>l.id===id).steps[n-1].at,query);
  assert(!paused);
}
search('refnud');
$('lessonSearch').onkeydown({key:'Enter',preventDefault(){}});
assert(video.src.endsWith('refund.webm'));
$('lessonFilter').value='Repairs';$('lessonFilter').onchange();
assert(!$('lessonList').querySelector('[data-lesson=refund]'));
$('lessonFilter').value='';
console.log('Verified ranked search and playback for '+cases.length+' queries');
search('尾款');assert($('lessonList').querySelector('[data-lesson="deposit"]'));
search('sell accessory');assert($('lessonList').querySelector('[data-lesson="sale"]'));
search('zxz222777');$('lessonList').querySelector('button').click();assert.equal($('lessonSearch').value,'');
$('lessonFilter').value='Sales and payments';$('lessonFilter').onchange();assert.equal($('lessonList').querySelectorAll('button').length,5);
$('lessonList').querySelector('button').click();
video.currentTime=9; video.onseeked();
$('trainingLanguage').value='zh';$('trainingLanguage').onchange();
assert($('lessonTitle').textContent.includes('配件'));
assert(/[一-龥]/.test($('currentInstruction').textContent));
assert.equal(video.currentTime,9);
assert(/[一-龥]/.test(cc.cues[0].text));
video.dispatchEvent(new window.Event('webkitbeginfullscreen'));
assert.equal(cc.mode,'showing');
video.dispatchEvent(new window.Event('webkitendfullscreen'));
assert.equal(cc.mode,'hidden');
$('lessonSteps').children[1].click();assert(!paused);
$('repairGuidesBtn').click();
assert(paused);assert($('training').hidden);
$('trainingBtn').click();
assert.equal(scripts().length,1);
video.onerror();assert(!$('videoError').hidden);assert($('lessonSteps').children.length);
console.log('DOM OK, including retry, navigation, bilingual search/filter, '+count+' seeks, pause and error path');

// Exercise the standalone DEMO shell with storage sentinels, without executing the POS.
const demo=fs.readFileSync(path.join(root,'demo.html'),'utf8');
const js=demo.slice(demo.indexOf('<script>')+8,demo.lastIndexOf('</script>'));
assert(document.querySelector('a[href="./demo.html?practice=1"]'));
for(const practice of [true,false]){
  const page=parseHTML(demo);
  const frame=page.document.getElementById('demo');
  const fakeFrame={};
  Object.defineProperty(frame,'contentWindow',{value:fakeFrame});
  const calls=[];
  let message;
  vm.runInNewContext(js,{
    URLSearchParams,location:{search:practice?'?practice=1':''},document:page.document,
    window:{addEventListener:(_,cb)=>{message=cb;}},
    localStorage:{
      getItem:k=>{calls.push('read');return '{"existing":"SAVED_DEMO_MARKER"}';},
      setItem:k=>calls.push('save'), removeItem:k=>calls.push('clear')
    },confirm:()=>true
  });
  assert.equal(frame.srcdoc.includes('SAVED_DEMO_MARKER'),!practice);
  assert(frame.srcdoc.indexOf('Content-Security-Policy') < frame.srcdoc.indexOf('@font-face'));
  assert(frame.srcdoc.indexOf('@font-face') < frame.srcdoc.indexOf('<script>'));
  assert.equal(Boolean(page.document.querySelector('header a')),!practice);
  const save={source:fakeFrame,origin:'null',data:{type:'techm8-demo-save',values:{demo:1}}};
  message({...save,source:{}});
  message({...save,origin:'https://example.invalid'});
  message(save);
  page.document.getElementById('reset').click();
  assert.deepEqual(calls,practice?[]:['read','save','clear']);
}
console.log('Practice session isolated and regular DEMO persistence preserved');
