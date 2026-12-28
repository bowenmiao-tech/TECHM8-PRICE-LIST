// node tests/pos-training.cjs [--decode] (keyframe decoding needs @napi-rs/canvas)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dir = path.resolve(__dirname, '../assets/pos-training');
const read = name => fs.readFileSync(path.join(dir,name));
const ctx = {window:{}};
vm.runInNewContext(read('courses.js').toString(),ctx);
vm.runInNewContext(read('checks.js').toString(),ctx);
const lessons = ctx.window.posCourses;
const loadImage = process.argv.includes('--decode') && require('@napi-rs/canvas').loadImage;

// Check EBML boundaries, the seek index and the exact duration of every step.
function elements(data) {
  const rows = [];
  let pos = 0;
  function vint(clear) {
    const length = Math.clz32(data[pos])-23;
    assert(length>=1 && length<=4);
    const value = data.readUIntBE(pos,length);
    pos += length;
    return clear ? value - 2**(7*length) : value;
  }
  while (pos<data.length) {
    const start=pos, id=vint(false), length=vint(true);
    const payload=data.subarray(pos,pos+length);
    assert.equal(payload.length,length);
    rows.push({start,id,payload,number:()=>payload.readUIntBE(0,length)});
    pos+=length;
  }
  return rows;
}
function child(row,id) {
  const result=elements(row.payload).find(e=>e.id===id);
  assert(result,'Missing EBML element '+id.toString(16));
  return result;
}
async function decode(vp8) {
  const header=Buffer.from('RIFF....WEBPVP8 ....');
  const pad=Buffer.alloc(vp8.length%2);
  header.writeUInt32LE(vp8.length+pad.length+12,4);
  header.writeUInt32LE(vp8.length,16);
  const frame=await loadImage(Buffer.concat([header,vp8,pad]));
  assert.equal(frame.width,1440);
  assert.equal(frame.height,900);
}
(async()=>{
  const topics=require('../scripts/pos-training/topics.json');
  const jobs={...require('../scripts/pos-training/operations.cjs'),...require('../scripts/pos-training/sales.cjs')};
  assert.deepEqual(Object.keys(jobs).sort(),topics.map(t=>t.id).sort());
  assert(lessons.length);
  const requireAll=process.argv.includes('--require-all');
  if(requireAll) assert.deepEqual(Array.from(lessons,l=>l.id),topics.map(t=>t.id));
  for(const {id} of topics){
    const chapters=[];
    await jobs[id].run({step:async(en,cn,...actions)=>{
      assert(en && cn && actions.length);
      chapters.push({en,cn});
    }});
    assert(chapters[ctx.window.posChecks[id][0]-1],id);
    if(requireAll){
      const lesson=lessons.find(l=>l.id===id);
      assert.equal(lesson.revision,jobs[id].revision||2,id);
      assert.deepEqual(Array.from(lesson.steps,({en,cn})=>({en,cn})),chapters,id);
    }
  }
  assert.equal(new Set(lessons.map(l=>l.id)).size,lessons.length);
  let frames=0,steps=0,total=0;
  for(const lesson of lessons){
    assert.match(lesson.id,/^[a-z-]+$/);
    assert(lesson.title && lesson.zh && lesson.group.length===2);
    const [stepNumber,en,zh]=ctx.window.posChecks[lesson.id];
    assert(lesson.steps[stepNumber-1] && en && zh);
    assert.equal(lesson.source,'pos-screencast');
    assert(topics.some(t=>t.id===lesson.id));
    assert.equal(read(lesson.id+'.jpg').readUInt16BE(),0xffd8);
    assert.equal(lesson.steps[0].at,0);
    for(const [i,step] of lesson.steps.entries()){
      assert(step.en && step.cn && step.at<lesson.seconds && (!i||lesson.steps[i-1].at<step.at));
      steps++;
    }
    const [head,segment]=elements(read(lesson.id+'.webm'));
    assert.equal(child(head,0x4282).payload.toString(),'webm');
    assert.equal(segment.id,0x18538067);
    assert.equal(child(child(segment,0x1549a966),0x4489).payload.readDoubleBE(),Math.round(lesson.seconds*1000));
    const clusters=elements(segment.payload).filter(e=>e.id===0x1f43b675);
    const cues=elements(child(segment,0x1c53bb6b).payload);
    assert(cues.length>1);
    assert.equal(clusters.length,cues.length);
    let ms=0;
    for(const [i,cluster] of clusters.entries()){
      const start=ms;
      assert.equal(child(cluster,0xe7).number(),ms);
      assert.equal(child(cues[i],0xb3).number(),ms);
      assert.equal(child(child(cues[i],0xb7),0xf1).number(),cluster.start);
      const blocks=elements(cluster.payload).filter(e=>e.id===0xa0);
      assert(blocks.length);
      for(const group of blocks){
        const block=child(group,0xa1).payload;
        assert.equal(block.readInt16BE(1)+start,ms);
        const vp8=block.subarray(4);
        if(ms===start){
          assert.equal(vp8[0]&1,0);
          assert.equal(vp8.readUIntBE(3,3),0x9d012a);
          assert.equal(vp8.readUInt16LE(6),1440);
          assert.equal(vp8.readUInt16LE(8),900);
          if(loadImage) await decode(vp8);
        }else{
          assert.equal(vp8[0]&1,1);
          assert(child(group,0xfb).payload.readInt32BE()<0);
        }
        ms+=child(group,0x9b).number();
        frames++;
      }
    }
    assert.equal(ms,Math.round(lesson.seconds*1000));
    total+=lesson.seconds;
  }
  console.log({lessons:lessons.length,steps,frames,total,decoded:!!loadImage});
})().catch(error=>{console.error(error);process.exitCode=1;});
