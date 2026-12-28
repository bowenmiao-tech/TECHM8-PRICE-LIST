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
for(const id of ['lessonFilter','trainingLanguage','issueLanguage']){
 Object.defineProperty($(id),'value',{value:id==='lessonFilter'?'':'en',writable:true});
}
function Option(name,value){const o=document.createElement('option');o.textContent=name;o.value=value;return o;}
const ctx=vm.createContext({window,document,Option,console});
const load=name=>vm.runInContext(fs.readFileSync(path.join(root,'assets/pos-training',name+'.js'),'utf8'),ctx);
load('checks');load('search');load('incidents');load('troubleshooting');load('player');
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

// Guides must remain read-only. Exercise all routes and timestamp mappings.
const {posIncidents}=window;
assert.equal(new Set(posIncidents.map(item=>item.id)).size,22);
const queryIssue=q=>{$('issueSearch').value=q;$('issueSearch').oninput()};
const firstIssue=()=>$('issueList').querySelector('[data-case]')?.dataset.case;
$('troubleBtn').click();
assert($('training').hidden && $('repairGuides').hidden && !$('troubleshooting').hidden);
for(const [i,n] of [[1,10],[2,12],[0,22]]) {
  $('issueFilters').children[i].click();
  assert.equal($('issueList').children.length,n);
}
const lookups=[
  ['刷卡成功没记录','P01'],['wrong paymnet method','P02'],['double charge','P03'],['检测费抵扣','P04'],
  ['退定金','P05'],['重发付款链接','P06'],['已付未到账','P07'],['cash card mismatch','P08'],
  ['钱箱少钱','P09'],['换货退差价','P10'],['返修','R01'],['warrnaty','R02'],['追加维修','R03'],
  ['paid not collected','R04'],['无法修复','R05'],['不提供密码','R06'],['不开机','R07'],['照片上传失败怎么办','R08'],
  ['中途取消','R09'],['跨店取机','R10'],['parts already ordered','R11'],['误点Done','R12']
];
for(const [q,id] of lookups) {
  queryIssue(q);
  assert.equal(firstIssue(),id,q);
  assert($('issueTitle').textContent.startsWith(id));
}
queryIssue('xyz123zz');assert($('issueDetail').hidden);
$('issueList').querySelector('button').click();assert.equal($('issueList').children.length,22);
let links=0;
for (const lang of ['en','zh']) {
  $('issueLanguage').value=lang;
  $('issueLanguage').onchange();
  assert.equal($('trainingLanguage').value,lang);
  const cn=lang==='zh';
  for(const item of posIncidents){
    $('issueList').querySelector('[data-case="'+item.id+'"]').click();
    assert($('issueTitle').textContent.includes(cn?item.zh:item.title));
    assert.equal($('issueFirst').textContent,item.first[+cn]);
    assert.equal($('issueStop').textContent,item.stop[+cn]);
    assert.equal($('issueSteps').children.length,3);
    assert.equal($('issueClips').children.length,2);
    for (const [i,clip] of item.clips.entries()){
      const [file,n]=clip.split(':');
      const target=posCourses.find(l=>l.id===file).steps[n-1];
      const btn=$('issueClips').children[i];
      assert(btn.textContent.includes(cn?target.cn:target.en));
      btn.click();
      assert(!$('training').hidden && $('troubleshooting').hidden && !$('backToIssue').hidden);
      assert(video.src.endsWith('/'+file+'.webm'));
      assert.equal(video.currentTime,target.at);
      assert(!paused);
      $('backToIssue').click();
      assert(paused && $('training').hidden && !$('troubleshooting').hidden);
      assert($('issueTitle').textContent.startsWith(item.id));
      links++;
    }
  }
}
$('trainingBtn').click();search('跨店取机');
assert(!$('relatedIssues').hidden);
$('lessonSearch').onkeydown({key:'Enter',preventDefault(){}});
assert.equal(firstIssue(),'R10');
$('issueClips').children[0].click();$('backToIssue').click();
assert.equal($('issueSearch').value,'跨店取机');
assert.equal(firstIssue(),'R10');
console.log('22 bilingual incident guides, '+links+' related video jumps, search, filters and return path OK');

// Direct entry must display text before the catalogue arrives, including on failure.
const fresh=parseHTML(fs.readFileSync(path.join(root,'problem-solving.html'),'utf8'));
const doc=fresh.document;
const local={location:{hash:'#troubleshooting'},posIncidents,createTrainingSearch:window.createTrainingSearch};
const isolated=vm.createContext({window:local,document:doc,Option});
for (const file of ['troubleshooting','player'])
  vm.runInContext(fs.readFileSync(path.join(root,'assets/pos-training',file+'.js'),'utf8'),isolated);
const get=id=>doc.getElementById(id);
get('trainingVideo').pause=()=>{};
Object.defineProperty(get('lessonFilter'),'value',{value:'',writable:true});
local.initPosTraining();
assert.equal(get('troubleshooting').hidden,false);
assert.equal(get('issueList').children.length,22);
const catalog=()=>doc.head.querySelector('script[src*="courses.js"]');
catalog().onerror();
assert(get('issueFirst').textContent);
get('issueClips').querySelector('button').click();
local.posCourses=posCourses;
catalog().onload();
assert.equal(get('issueClips').children.length,2);
assert(!get('trainingVideo').src);
get('trainingBtn').click();
assert(get('trainingVideo').src.endsWith('opening.webm'));
console.log('Direct troubleshooting link, catalogue retry and deferred video load OK');
