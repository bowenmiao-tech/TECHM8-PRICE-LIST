const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {chromium}=require('playwright');
const {record,dir,work}=require('./capture.cjs');
const topics=require('./topics.json');
const jobs={...require('./operations.cjs'),...require('./sales.cjs')};
const catalogue=path.join(dir,'courses.js');
function publish(lessons){
  const complete=topics.flatMap(t=>{
    const lesson=lessons.find(l=>l.id===t.id);
    return lesson?[{...lesson,...t}]:[];
  });
  fs.writeFileSync(catalogue+'.tmp','// Verified local POS screen recordings\nwindow.posCourses = '+JSON.stringify(complete,null,2)+';\n');
  fs.renameSync(catalogue+'.tmp',catalogue);
}
async function main(){
  fs.mkdirSync(work,{recursive:true});
  const ctx={window:{}};
  vm.runInNewContext(fs.readFileSync(catalogue,'utf8'),ctx);
  const lessons=ctx.window.posCourses.filter(l=>l.source==='pos-screencast'&&fs.existsSync(path.join(dir,l.id+'.webm')));
  const list=process.argv.slice(2);
  const selected=(list.length?list:Object.keys(jobs).filter(id=>!lessons.some(l=>l.id===id&&l.revision===(jobs[id].revision||2))));
  if(!selected.length)return console.log('All lessons are already recorded.');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const failed=[];
  try{
    const queue=selected.slice();
    async function worker(){
     while(queue.length){
      const id=queue.shift();
      const topic=topics.find(t=>t.id===id);
      if(!topic||!jobs[id])throw Error('Unknown lesson '+id);
      console.log('\nRecording '+topic.title);
      try{
        const lesson=await record(browser,{...topic,...jobs[id]});
        const old=lessons.findIndex(l=>l.id===id);
        if(old>=0)lessons.splice(old,1);
        lessons.push(lesson);
        publish(lessons);
        console.log('OK '+id+' · '+lesson.seconds+' s');
      }catch(e){
        failed.push(id);
        console.error('FAILED '+id+'\n'+e.stack);
        if(!browser.isConnected() || (!lessons.length && failed.length>=3))break;
      }
     }
    }
    await Promise.all([worker(),worker(),worker()]);
  }finally{await browser.close()}
  console.log('Verified recordings: '+lessons.length+' / '+topics.length);
  if(failed.length){console.error('Failed: '+failed.join(', '));process.exitCode=1;}
}
main().catch(e=>{console.error(e);process.exitCode=1});
