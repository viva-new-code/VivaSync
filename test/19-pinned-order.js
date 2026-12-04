// Internal pinned-stack order and placement among pinned units both synchronize.
// Exercise the 8.3 external-ID, lower-strip receive path and provenance rules.
const { createEnv, ok, done } = require('./harness');
const WORK = 1717425015828;
const url = n => `https://pinned-order.example/${n}`;
const env = createEnv({ groupLatencyMs: 10, tabs: [
  { id: 11, url: url(1), ws: WORK, pinned: true, active: true },
  ...[2,3,4].map((n,i) => ({ id: 21+i, url: url(n), ws: WORK, pinned: true, group: 'pair', stackName: 'Pair', stackColor: 'color4' })),
  ...[5,6].map((n,i) => ({ id: 31+i, url: url(n), ws: WORK, pinned: true, group: 'other', stackName: 'Other' })),
  { id: 41, url: url(7), ws: WORK, pinned: true },
  { id: 51, url: url(8), ws: WORK },
] });
const tab = (n, pinned = false) => ({ type: 'tab', url: url(n), pinned });
const stack = (name, ns, pinned = true) => ({ type: 'stack', name, pinned,
  color: name === 'Pair' ? 'color4' : null, tabs: ns.map(n => tab(n,pinned)) });
const items = (ns, pinned = true) => [tab(7,true), stack('Other',[5,6]), stack('Pair',ns,pinned), tab(1,true),tab(8)];
const peer = (version, xs) => ({ workspace:'Work', origin:'boxB', version, timestamp:version, items:xs });
const own = () => JSON.parse(env.noteByTitle('Work-boxA.json').content);
const docMembers = name => own().items.find(i => i.type === 'stack' && i.name === name)?.tabs.map(t => t.url);
const members = name => env.stacks(WORK).find(s => s.name === name)?.urls;
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const id = n => env.TABS.find(t => t.url === url(n)).id;
const pinnedUnits = () => {
  const seen = new Set();
  return env.TABS.slice().sort((a,b)=>a.index-b.index).filter(t=>t.pinned).flatMap(t=>{
    const e=JSON.parse(t.vivExtData), key=e.group || t.id;
    if(seen.has(key))return []; seen.add(key); return [key];
  });
};
const wait = async (label, pred) => {
  for(let i=0;i<150;i++){if(pred())return; await env.sleep(20);}
  throw new Error('timed out: '+label);
};

(async()=>{
  const W = await env.boot();
  await env.setConfig({workspaces:['Work'],autoPull:false,settings:{minNoteWriteGapMs:0,
    urlSettleMs:0,writeDebounceMs:40,groupSettleRetryMs:100}});
  await W.reconcile('Work');
  await wait('baseline',()=>env.noteByTitle('Work-boxA.json'));
  const baseline=own().version;
  env.moveTabs([21,22,23],0); // user moves a whole pinned stack
  env.moveTab(41,0); // and a standalone pinned tab
  await wait('pinned unit publication',()=>own().version>baseline);
  ok('1. moving pinned units alone publishes a fresh origination',own().origin==='boxA');
  const placement=[41,'other','pair',11];

  const calls=[], original=vivaldi.tabsPrivate.move;
  vivaldi.tabsPrivate.move=(o,cb)=>{calls.push(structuredClone(o));return original(o,cb);};
  await env.putPeerDoc('Work-boxB.json',peer(10,items([4,3,2])));
  env.OPS.length=0;
  await W.reconcile('Work');
  await wait('reversal ACK',()=>own().version===10);
  ok('2a. peer pinned member reversal is applied exactly',equal(members('Pair'),[4,3,2].map(url)));
  ok('2b. standalone pinned tabs and pinned stacks follow peer placement',equal(pinnedUnits(),placement));
  const lowerCalls=calls.filter(o=>o.tweaks.includes('strip-down'));
  ok('2c. member reversal uses two tab external-ID lower-strip moves',lowerCalls.length===2 && lowerCalls.every(o=>
    o.extIds?.length===1 && o.extIds[0].startsWith('tab-') && o.workspaceId===WORK &&
    o.tweaks.includes('strip-down') && !o.tweaks.includes('strip-up')),
    JSON.stringify(calls));
  ok('2d. reorder neither unpins, groups, creates nor closes tabs',env.OPS.every(o=>o.op==='move'));
  ok('2e. group, colour, name, workspace and pins survive',env.TABS.filter(t=>[21,22,23].includes(t.id)).every(t=>{
    const e=JSON.parse(t.vivExtData);return t.pinned && e.group==='pair' && e.fixedGroupTitle==='Pair' &&
      e.groupColor==='color4' && e.workspaceId===WORK;
  }));
  ok('2f. exact member order is acknowledged under peer provenance',own().origin==='boxB' &&
    equal(docMembers('Pair'),[4,3,2].map(url)));
  calls.length=0;
  await W.reconcile('Work'); await env.sleep(180);
  ok('3. same state makes no further move or publication',calls.length===0 && own().version===10);

  env.moveTab(id(2),env.TABS.find(t=>t.id===id(4)).index);
  await wait('local member publication',()=>own().origin==='boxA');
  ok('4. local pinned member drag is a fresh origination',own().version===11 &&
    equal(docMembers('Pair'),[2,4,3].map(url)));
  ok('4b. member drag preserves pinned unit placement',equal(pinnedUnits(),placement));

  env.setLoadLatency(700);
  await env.updateNote('Work-boxB.json',peer(12,items([2,9,4,3])));
  await W.reconcile('Work');
  ok('5a. loading newborn is inserted inside the pinned stack',equal(members('Pair'),[2,9,4,3].map(url)));
  ok('5b. the new member is still loading and already pinned',env.TABS.find(t=>t.id===id(9)).status==='loading' &&
    env.TABS.find(t=>t.id===id(9)).pinned);
  await wait('insertion ACK',()=>own().version===12);
  env.setLoadLatency(60);
  ok('5c. extension preserves pinned placement',equal(pinnedUnits(),placement));

  await env.updateNote('Work-boxB.json',peer(13,items([3,4,9,2])));
  await W.reconcile('Work');
  await wait('four-member reversal ACK',()=>own().version===13);
  ok('6. four-member pinned reversal has exact live and ACK order',
    equal(members('Pair'),[3,4,9,2].map(url)) && equal(docMembers('Pair'),[3,4,9,2].map(url)));

  await env.updateNote('Work-boxB.json',peer(14,[...items([3,4,9,2]),stack('New',[12,10,11])]));
  await W.reconcile('Work');
  await wait('new pinned stack ACK',()=>own().version===14);
  ok('7. new pinned stack preserves its exact creation order',equal(members('New'),[12,10,11].map(url)) &&
    equal(docMembers('New'),[12,10,11].map(url)));

  await env.updateNote('Work-boxB.json',peer(15,items([2,9,4,3],false)));
  await W.reconcile('Work');
  await wait('unpin ACK',()=>own().version===15);
  ok('8. unpin and member reorder apply together',equal(members('Pair'),[2,9,4,3].map(url)) &&
    env.stacks(WORK).find(s=>s.name==='Pair').pinned===false);
  env.breakGroupOnPin(true);
  await env.updateNote('Work-boxB.json',peer(16,items([3,4,9,2])));
  await W.reconcile('Work');
  await wait('pin rebuild ACK',()=>own().version===16);
  env.breakGroupOnPin(false);
  ok('9. pin-phase rebuild is followed by exact pinned member ordering',
    equal(members('Pair'),[3,4,9,2].map(url)) && env.stacks(WORK).find(s=>s.name==='Pair').pinned);
  ok('9b. successful receive paths log no unexpected errors',env.consoleErrors.length===0,
    env.consoleErrors.join(' | '));

  // A lower-strip move must not silently strip a pin. No unpin/reorder/repin
  // workaround: the existing incomplete-apply guard holds ALL publication.
  let fault=true;
  vivaldi.tabsPrivate.move=(o,cb)=>{
    const result=original(o,cb);
    if(fault && o.tweaks.includes('strip-down')){
      const t=env.TABS.find(t=>JSON.parse(t.vivExtData).ext_id===o.extIds[0]);
      if(t)env.pin(t.id,false);
    }
    return result;
  };
  const beforeFailure=own().version;
  await env.updateNote('Work-boxB.json',peer(17,items([2,9,4,3])));
  await W.reconcile('Work');
  await env.sleep(350);
  await W.writeNow();
  ok('10a. pin-damaging move is not acknowledged or published',own().version===beforeFailure);
  fault=false;
  await W.reconcile('Work');
  await wait('same-provenance retry',()=>own().version===17);
  ok('10b. recovered primitive can apply the same pending provenance',own().origin==='boxB' &&
    equal(members('Pair'),[2,9,4,3].map(url)) && env.stacks(WORK).find(s=>s.name==='Pair').pinned);
  const beforeRotation=pinnedUnits();
  env.OPS.length=0;
  await env.updateNote('Work-boxB.json',peer(18,items([3,2,9,4])));
  await W.reconcile('Work');
  await wait('before-anchor rotation',()=>own().version===18);
  ok('11. last member rotates before the first with one move and no unit repositioning',
    equal(members('Pair'),[3,2,9,4].map(url)) && equal(pinnedUnits(),beforeRotation) &&
    env.OPS.length===1 && env.OPS[0].op==='move');
  done();
})().catch(e=>{console.error(e);process.exit(1);});
