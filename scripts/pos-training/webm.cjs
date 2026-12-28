// Mux the VP8 stream from Chrome. Store variable-duration
// frames in a seekable WebM, with a cue and a cluster at each keyframe.
const bytes=n=>Buffer.from(n.toString(16).padStart(Math.ceil(n.toString(16).length/2)*2,'0'),'hex');
function size(n){
  let length=1;
  while(n>=2**(length*7)-1)length++;
  return bytes(2**(length*7)+n);
}
function tag(id,...parts){
  const data=Buffer.concat(parts.map(p=>typeof p==='number'?bytes(p):Buffer.from(p)));
  return Buffer.concat([bytes(id),size(data.length),data]);
}
module.exports=function webm(frames,duration,width,height){
  const head=tag(0x1a45dfa3,tag(0x4286,1),tag(0x42f7,1),tag(0x42f2,4),tag(0x42f3,8),
    tag(0x4282,'webm'),tag(0x4287,2),tag(0x4285,2));
  const time=Buffer.alloc(8);
  time.writeDoubleBE(duration);
  const info=tag(0x1549a966,tag(0x2ad7b1,1000000),tag(0x4d80,'TECHM8'),tag(0x5741,'TECHM8'),tag(0x4489,time));
  const tracks=tag(0x1654ae6b,tag(0xae,tag(0xd7,1),tag(0x73c5,1),tag(0x83,1),tag(0x9c,0),
    tag(0x86,'V_VP8'),tag(0xe0,tag(0xb0,width),tag(0xba,height))));
  const clusters=[];
  frames.forEach(({at,cue,data},i)=>{
    if(cue)clusters.push({at,items:[tag(0xe7,at)]});
    const cluster=clusters.at(-1);
    const flags=Buffer.from([0x81,0,0,0]);
    flags.writeInt16BE(at-cluster.at,1);
    const durationTag=tag(0x9b,(frames[i+1]?.at??duration)-at);
    if(cue)cluster.items.push(tag(0xa0,tag(0xa1,flags,data),durationTag));
    else {
      const reference=Buffer.alloc(4);
      reference.writeInt32BE(frames[i-1].at-at);
      cluster.items.push(tag(0xa0,tag(0xa1,flags,data),durationTag,tag(0xfb,reference)));
    }
  });
  const chunks=clusters.map(c=>tag(0x1f43b675,...c.items));
  // Fixed width cue positions allow us to put the index before the video.
  function index(offset){
    return tag(0x1c53bb6b,...clusters.map(({at},i)=>{
      const position=Buffer.alloc(4);
      position.writeUInt32BE(offset);
      offset+=chunks[i].length;
      return tag(0xbb,tag(0xb3,at),tag(0xb7,tag(0xf7,1),tag(0xf1,position)));
    }));
  }
  const cues=index(info.length+tracks.length+index(0).length);
  return Buffer.concat([head,tag(0x18538067,info,tracks,cues,...chunks)]);
};
