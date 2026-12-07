// Pinned top-level order is its own sequence, with Vivaldi owning the section.
const { createEnv, ok, done } = require('./harness');
const WORK = 1717425015828, PERSONAL = 1783536779848;
const url = n => `https://pinned-units.example/${n}`;
const env = createEnv({ groupLatencyMs: 10, tabs: [
  { id: 11, url: url(1), ws: WORK, pinned: true, active: true },
  { id: 31, url: url('foreign'), ws: PERSONAL, pinned: true },
  { id: 12, url: url(2), ws: WORK, pinned: true },
  { id: 41, url: url(99), ws: WORK, pinned: true },
  ...[5,6].map((n,i)=>({id:15+i,url:url(n),ws:WORK,pinned:true,group:'s',stackName:'S',stackColor:'color4'})),
  ...[7,8].map((n,i)=>({id:17+i,url:url(n),ws:WORK,pinned:true,group:'t',stackName:'T'})),
  { id: 13, url: url(3), ws: WORK, pinned: true },
  { id: 21, url: url('u'), ws: WORK },
  { id: 22, url: url('v'), ws: WORK },
] });
const tab = (n,pinned=true)=>({type:'tab',url:url(n),pinned});
const stack = name=>({type:'stack',name,pinned:true,color:name==='S'?'color4':null,
  tabs:(name==='S'?[5,6]:[7,8]).map(n=>tab(n))});
const unit = key=>typeof key==='number'?tab(key):stack(key);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ext=t=>JSON.parse(t.vivExtData);
const own=()=>JSON.parse(env.noteByTitle('Work-boxA.json').content);
const units=()=>{
  const seen=new Set();
  return env.TABS.slice().sort((a,b)=>a.index-b.index)
    .filter(t=>ext(t).workspaceId===WORK && t.pinned && t.url!==url(99)).flatMap(t=>{
      const e=ext(t);
      if(!e.group)return [Number(t.url.split('/').at(-1))];
      if(seen.has(e.group))return []; seen.add(e.group); return [e.fixedGroupTitle];
    });
};
const plain=()=>env.TABS.slice().sort((a,b)=>a.index-b.index)
  .filter(t=>ext(t).workspaceId===WORK && !t.pinned).map(t=>t.url);
const docUnits=()=>own().items.filter(i=>i.pinned).map(i=>i.type==='stack'?i.name:Number(i.url.split('/').at(-1)));
const wait=async(label,pred)=>{
  for(let i=0;i<200;i++){if(pred())return;await env.sleep(20);}
  throw new Error('timed out: '+label);
};

(async()=>{
  const W=await env.boot();
  await env.setConfig({workspaces:['Work'],exceptions:[url(99)],autoPull:false,
    settings:{minNoteWriteGapMs:0,urlSettleMs:0,writeDebounceMs:40,groupSettleRetryMs:100}});
  await W.reconcile('Work');
  const original=vivaldi.tabsPrivate.move, calls=[];
  vivaldi.tabsPrivate.move=(o,cb)=>{calls.push(structuredClone(o));return original(o,cb);};
  const deliver=async(version,items)=>{
    const d={workspace:'Work',origin:'boxB',version,timestamp:version,items};
    if(env.noteByTitle('Work-boxB.json'))await env.updateNote('Work-boxB.json',d);
    else await env.putPeerDoc('Work-boxB.json',d);
    calls.length=0;env.OPS.length=0;
    await W.reconcile('Work');
  };
  const withPlain=keys=>[tab('u',false),...keys.map(unit),tab('v',false)];
  const baselineTabs=new Map(env.TABS.map(t=>[t.id,{pin:t.pinned,ext:t.vivExtData}]));

  await deliver(10,withPlain([2,'S','T',3,1]));
  await wait('rotation ACK',()=>own().version===10);
  ok('1a. mixed pinned rotation is exactly one move',equal(units(),[2,'S','T',3,1]) && calls.length===1,JSON.stringify(calls));
  ok('1b. unpinned order is unchanged by pinned placement',equal(plain(),[url('u'),url('v')]));
  ok('1c. all pin, group, workspace, name and colour attributes survive',env.TABS.every(t=>{
    const before=baselineTabs.get(t.id);return before && before.pin===t.pinned && before.ext===t.vivExtData;
  }));
  ok('1d. acknowledgement contains the exact pinned sequence under peer provenance',own().origin==='boxB' && equal(docUnits(),units()));

  await deliver(11,withPlain([1,3,'T','S',2]));
  await wait('reversal ACK',()=>own().version===11);
  ok('2a. reversal of five pinned units uses four moves',equal(units(),[1,3,'T','S',2]) && calls.length===4);
  ok('2b. whole stacks are addressed by group external ID',calls.some(o=>o.extIds?.[0]==='s') && calls.some(o=>o.extIds?.[0]==='t') && calls.every(o=>
    typeof o.target==='string' && o.workspaceId===WORK && o.tweaks.includes('strip-up')));
  ok('2c. stack member sequences remain unchanged',env.stacks(WORK).every(s=>equal(s.urls,(s.name==='S'?[5,6]:[7,8]).map(url))));
  const protectedIds=[31,41].map(id=>ext(env.TABS.find(t=>t.id===id)).ext_id);
  ok('2d. foreign and excepted pins are never explicitly moved',calls.every(o=>!o.extIds.some(id=>protectedIds.includes(id))) &&
    env.TABS.some(t=>t.id===31 && ext(t).workspaceId===PERSONAL) && env.TABS.some(t=>t.id===41));
  calls.length=0;
  const acknowledged=env.noteByTitle('Work-boxA.json').content;
  await W.reconcile('Work');await env.sleep(150);
  ok('3. same order has zero moves and no further publication',calls.length===0 && env.noteByTitle('Work-boxA.json').content===acknowledged);

  const s=env.TABS.filter(t=>ext(t).group==='s').map(t=>t.id);
  env.moveTabs(s,0);
  await wait('local stack drag',()=>own().origin==='boxA');
  ok('4. dragging a pinned stack publishes a fresh version',own().version===12 && equal(docUnits(),['S',1,3,'T',2]));
  env.moveTab(12,0);
  await wait('local tab drag',()=>own().version===13);
  ok('5. dragging a standalone pin publishes its position',own().origin==='boxA' && equal(docUnits(),[2,'S',1,3,'T']));

  // Deliberate document interleaving must not produce a cross-pin move.
  await deliver(20,[tab('v',false),unit('S'),tab('u',false),unit(1),unit(3),unit('T'),unit(2)]);
  await wait('partition ACK',()=>own().version===20);
  ok('6a. each section follows its own document subsequence',equal(units(),['S',1,3,'T',2]) && equal(plain(),[url('v'),url('u')]));
  ok('6b. each move anchors within the same pin state',calls.every(o=>{
    const source=env.TABS.find(t=>ext(t).ext_id===o.extIds[0] || ext(t).group===o.extIds[0]);
    const anchor=env.TABS.find(t=>ext(t).ext_id===o.target || ext(t).group===o.target);
    return source && anchor && source.pinned===anchor.pinned;
  }));

  await deliver(21,[1,3,'T','S',2].map(unit));
  await wait('pinned-only ACK',()=>own().version===21);
  ok('7. pinned-only workspace orders without an unpinned anchor',plain().length===0 && equal(units(),[1,3,'T','S',2]));
  env.setLoadLatency(600);
  await deliver(22,[1,4,3,'T','S',2].map(unit));
  const newborn=env.TABS.find(t=>t.url===url(4));
  ok('8a. a loading pinned newborn receives its requested position',newborn.status==='loading' && newborn.pinned && equal(units(),[1,4,3,'T','S',2]));
  ok('8b. insertion does not unpin or reopen existing units',!env.OPS.some(o=>['pin','unpin-by-move','remove'].includes(o.op)));
  await wait('newborn ACK',()=>own().version===22);
  env.setLoadLatency(60);

  await deliver(23,[tab('u',false),unit(1),unit(4),unit(3),unit('T'),unit('S'),tab(2,false)]);
  await wait('unpin ACK',()=>own().version===23);
  ok('9. unpinning changes section, then each section is ordered',equal(units(),[1,4,3,'T','S']) && equal(plain(),[url('u'),url(2)]));
  ok('9b. successful placement paths log no errors',env.consoleErrors.length===0,env.consoleErrors.join(' | '));

  let fault=true;
  vivaldi.tabsPrivate.move=(o,cb)=>{
    const result=original(o,cb);
    if(fault && o.tweaks.includes('strip-up') && o.extIds?.[0]==='s')env.pin(15,false);
    return result;
  };
  await deliver(24,[unit('S'),unit(1),unit(4),unit(3),unit('T'),tab('u',false),tab(2,false)]);
  await env.sleep(350);await W.writeNow();
  ok('10a. pin-damaging whole-stack move holds publication, including forced writes',own().version===23);
  fault=false;
  await W.reconcile('Work');
  await wait('pending retry ACK',()=>own().version===24);
  ok('10b. the same pending provenance recovers with group and pins intact',own().origin==='boxB' && equal(units(),['S',1,4,3,'T']) &&
    env.stacks(WORK).find(s=>s.name==='S')?.pinned);
  done();
})().catch(e=>{console.error(e);process.exit(1);});
