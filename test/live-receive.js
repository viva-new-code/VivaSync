// Optional Linux integration test (Node >=22). Only connects to the new,
// unsigned-in profile it launches. Tests this checkout, not an installed mod.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Evaluated in Vivaldi's UI context. Inject peer documents at the receiving
// end of transport; do not call reconcile after delivery. Inspect BOTH the
// native strip and the acknowledgement, including its provenance.
async function receive(port) {
  const wait = async (label, fn) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(label + ': ' + JSON.stringify(window.VivaSync?.log(20)));
  };
  await wait('engine ready', () => window.VivaSync?.config);
  const ws = Date.now(), name = 'ReceiveTest', device = VivaSync.config().device;
  await vivaldi.prefs.set({ path: 'vivaldi.workspaces.list', value: [{ id: ws, name }] });
  // Opening the picker also refreshes the cached workspace preference.
  await VivaSync.settings();
  const [anchor] = await chrome.tabs.query({active: true, currentWindow: true});
  const neighbour = await chrome.tabs.create({url:'about:blank',active:false});
  const placement = await vivaldi.tabsPrivate.move({tabIds:[anchor.id], target:JSON.parse(neighbour.vivExtData).ext_id, workspaceId:ws, tweaks:['do-not-reparent','above']});
  if (!placement.success) throw new Error(JSON.stringify(placement));
  const url = n => `http://127.0.0.1:${port}/${n}`;
  await chrome.tabs.update(anchor.id, {url:url(1)});
  await wait('initial page navigation', async () => (await chrome.tabs.get(anchor.id)).url === url(1));
  const tab = n => ({type:'tab', url:url(n)});
  const stack = (pinned, members = [2,3]) => ({type:'stack', name:'Spanish', pinned,
    tabs:members.map(n=>({...tab(n),pinned}))});
  const notes = async () => (await vivaldi.notes.getTree())[0].children.find(n => n.title === 'VivaSync');
  const folder = await notes();
  const cfg = folder.children.find(n => n.title === 'sync.config');
  await vivaldi.notes.update(cfg.id, {content:JSON.stringify({workspaces:[{name,peers:[device,'peer']}],
    settings:{urlSettleMs:0,minNoteWriteGapMs:0,remoteDebounceMs:100}})});
  await VivaSync.reloadConfig();
  await VivaSync.reconcile(name); // materialize / publish the baseline
  const own = async () => (await notes()).children.find(n => n.title === `${name}-${device}.json`);
  await wait('baseline', own);
  let peer;
  const steps = [
    [tab(1),tab(2),tab(3)],
    [tab(3),tab(4),tab(1),tab(2)],
    [stack(false),tab(4),tab(1)],
    [tab(4),tab(1),stack(false,[3,2])], // move the whole stack and reverse its members
    [stack(true),tab(1),tab(4)],
    [tab(1),tab(4)],
    [stack(true),tab(1),tab(4)], // receive a pinned stack when neither tab exists here
    [stack(true,[3,2]),tab(1),tab(4)], // reorder pinned members in place
    [stack(true,[3,5,2]),tab(1),tab(4)], // insert a pinned member in the middle
    [stack(true,[2,5,3]),tab(1),tab(4)], // reverse a three-member pinned stack
    [stack(true,[3,2,5]),tab(1),tab(4)], // rotate last member before first
    [stack(false,[3,2,5]),tab(1),tab(4)], // unpin and reorder in one apply
    [stack(true,[5,3,2]),tab(1),tab(4)], // pin and reorder in one apply
  ];
  for (const [i, items] of steps.entries()) {
    const version = 100+i, content = JSON.stringify({workspace:name,origin:'peer',version,timestamp:version,items});
    if (peer) await vivaldi.notes.update(peer.id,{content});
    else peer = await vivaldi.notes.create({parentId:folder.id,title:`${name}-peer.json`,type:'note',content});
    const ack = async () => JSON.parse((await own()).content);
    await wait('ack of v'+version, async () => (await ack()).version === version);
    const view = x => x.map(t => {
      if (t.type === 'tab') return t.url;
      const members = t.tabs.map(m => m.url);
      return [t.name, !!t.pinned, members];
    });
    const doc = await ack();
    if (doc.origin !== 'peer' || JSON.stringify(view(doc.items)) !== JSON.stringify(view(items))) {
      throw new Error('wrong acknowledgement: '+JSON.stringify(doc));
    }
    const live = (await chrome.tabs.query({windowId:anchor.windowId})).sort((a,b)=>a.index-b.index)
      .filter(t => JSON.parse(t.vivExtData).workspaceId === ws && t.id !== neighbour.id);
    const expected = items.flatMap(t => t.tabs || [t]).map(t => t.url);
    const actual = live.map(t=>t.url);
    const groupAt = items.findIndex(t => t.type === 'stack');
    const group = items[groupAt];
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error(`strip: ${actual}; expected ${expected}`);
    if (group) {
      const members = live.slice(groupAt, groupAt+group.tabs.length);
      const exts = members.map(t=>JSON.parse(t.vivExtData));
      if (!exts[0].group || !exts.every(e => e.group === exts[0].group && e.fixedGroupTitle === 'Spanish') ||
          !members.every(t=>t.pinned === group.pinned)) throw new Error('stack missing from strip');
    }
  }
  // Pinned units follow the peer within their native section, independently
  // of the member sequences inside each stack.
  const other = ns => ({type:'stack',name:'Other',pinned:true,tabs:ns.map(n=>({...tab(n),pinned:true}))});
  const deliver = async (version, items) => {
    await vivaldi.notes.update(peer.id,{content:JSON.stringify({workspace:name,origin:'peer',version,timestamp:version,items})});
    await wait('pinned units ACK '+version,async()=>{
      const doc=JSON.parse((await own()).content);
      return doc.version===version && doc.origin==='peer';
    });
  };
  const pinnedUnits = async () => {
    const seen=new Set();
    return (await chrome.tabs.query({windowId:anchor.windowId})).sort((a,b)=>a.index-b.index)
      .filter(t=>t.pinned && JSON.parse(t.vivExtData).workspaceId===ws).flatMap(t=>{
        const e=JSON.parse(t.vivExtData), key=e.group || e.ext_id;
        if(seen.has(key))return []; seen.add(key);return [e.group ? e.fixedGroupTitle : t.url];
      });
  };
  await deliver(200,[{...tab(6),pinned:true},stack(true,[5,3,2]),other([7,8]),tab(1),tab(4)]);
  // A pinned newborn can take the existing workspace-placement fallback and
  // lose its pin. Establish the requested pin on the now-materialized tab
  // before measuring a pure member reorder, which must not move pinned units.
  await deliver(201,[{...tab(6),pinned:true},stack(true,[5,3,2]),other([7,8]),tab(1),tab(4)]);
  const pinnedPlacement=await pinnedUnits();
  if(pinnedPlacement.length!==3) throw new Error('expected two pinned stacks and one standalone pin');
  await deliver(202,[other([8,7]),stack(true,[2,3,5]),{...tab(6),pinned:true},tab(1),tab(4)]);
  if(JSON.stringify(await pinnedUnits())!==JSON.stringify(['Other','Spanish',url(6)])) throw new Error('pinned unit order did not land: '+JSON.stringify({before:pinnedPlacement,after:await pinnedUnits(),log:VivaSync.log(60)}));
  const doc=JSON.parse((await own()).content);
  for(const [title,ns] of [['Spanish',[2,3,5]],['Other',[8,7]]]){
    const st=doc.items.find(i=>i.type==='stack' && i.name===title);
    const live=(await chrome.tabs.query({windowId:anchor.windowId})).sort((a,b)=>a.index-b.index)
      .filter(t=>JSON.parse(t.vivExtData).fixedGroupTitle===title);
    if(JSON.stringify(st?.tabs.map(t=>t.url))!==JSON.stringify(ns.map(url)) ||
       JSON.stringify(live.map(t=>t.url))!==JSON.stringify(ns.map(url)) ||
       !live.every(t=>t.pinned && JSON.parse(t.vivExtData).workspaceId===ws)) throw new Error('pinned member state mismatch');
  }
  await deliver(203,[stack(true,[2,3,5]),{...tab(6),pinned:true},other([8,7]),tab(1),tab(4)]);
  if(JSON.stringify(await pinnedUnits())!==JSON.stringify(['Spanish',url(6),'Other'])) throw new Error('pinned rotation did not land');
  const native = await chrome.tabs.query({windowId:anchor.windowId});
  const ext = t => JSON.parse(t.vivExtData);
  const moved = await vivaldi.tabsPrivate.move({extIds:[ext(native.find(t=>ext(t).fixedGroupTitle==='Other')).group],
    target:ext(native.find(t=>ext(t).fixedGroupTitle==='Spanish')).group,workspaceId:ws,
    tweaks:['do-not-reparent','above','strip-up']});
  if(moved.success===false) throw new Error(JSON.stringify(moved));
  await wait('local pinned stack drag',async()=>{
    const d=JSON.parse((await own()).content);
    return d.origin===device && d.version>203 && d.items.filter(i=>i.pinned)[0]?.name==='Other';
  });
  const localVersion=JSON.parse((await own()).content).version;
  const tabMove = await vivaldi.tabsPrivate.move({extIds:[ext(native.find(t=>t.url===url(6))).ext_id],
    target:ext(native.find(t=>ext(t).fixedGroupTitle==='Other')).group,workspaceId:ws,
    tweaks:['do-not-reparent','above','strip-up']});
  if(tabMove.success===false) throw new Error(JSON.stringify(tabMove));
  await wait('local pinned tab drag',async()=>{
    const d=JSON.parse((await own()).content);
    return d.origin===device && d.version>localVersion && d.items.filter(i=>i.pinned)[0]?.url===url(6);
  });
  const finalTabs = (await chrome.tabs.query({windowId:anchor.windowId})).sort((a,b)=>a.index-b.index)
    .filter(t=>ext(t).workspaceId===ws);
  if(finalTabs.filter(t=>t.pinned).length!==6 || !finalTabs.slice(0,6).every(t=>t.pinned) || JSON.stringify(finalTabs.filter(t=>!t.pinned).map(t=>t.url))!==JSON.stringify([url(1),url(4)])) throw new Error('pin state, native pinned section or unpinned order changed');
  return 'PASS: peer and local pinned unit order, whole-stack moves, exact member order, pin state, and independent unpinned section';
}

(async () => {
  const bin = process.env.VIVALDI_BIN || 'vivaldi';
  console.log(execFileSync(bin,['--version'],{encoding:'utf8'}).trim());
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'vivasync-test-'));
  const proc = spawn(bin,[`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--ozone-platform=headless',
    '--debug-packed-apps','--disable-sync','--no-first-run','about:blank'],{stdio:'ignore'});
  const exited = once(proc,'exit');
  let ws;
  const server = require('node:http').createServer((req,res) => res.end('test page'));
  try {
    server.listen(0, '127.0.0.1'); await once(server,'listening');
    let core;
    for (let i=0;i<100 && !core;i++) {
      if (proc.exitCode != null) throw new Error('Vivaldi exited at startup');
      try {
        const port = (await fs.readFile(path.join(dir,'DevToolsActivePort'),'utf8')).split('\n')[0];
        core = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t=>t.url.endsWith('/main.html'));
      } catch (_) { /* still starting */ }
      if (!core) await sleep(100);
    }
    if (!core) throw new Error('no Vivaldi main.html target');
    ws = new WebSocket(core.webSocketDebuggerUrl);
    await once(ws,'open');
    let seq = 0;
    const send = (method,params) => new Promise((resolve,reject) => {
      const id = ++seq;
      const timer = setTimeout(()=>reject(new Error('CDP timeout: '+method)),60000);
      const handler = e => {
        const m = JSON.parse(e.data);
        if (m.id !== id) return;
        ws.removeEventListener('message',handler); clearTimeout(timer);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      };
      ws.addEventListener('message',handler); ws.send(JSON.stringify({method,params,id}));
    });
    // First script in the fresh main document wins the mod's singleton guard,
    // even when an older VivaSync is installed in Vivaldi's resources.
    const source = await fs.readFile(path.join(__dirname,'../mod/vivasync-mod.js'),'utf8');
    await send('Page.enable',{});
    await send('Page.addScriptToEvaluateOnNewDocument',{source:`${source}\nwindow.__testCheckoutLoaded = true;`});
    await send('Page.reload',{});
    await sleep(1500);
    const version = source.match(/const VERSION = "([^"]+)"/)[1];
    const r = await send('Runtime.evaluate',{expression:`(async()=>{if (!window.__testCheckoutLoaded) throw Error('checkout not injected'); const result = await (${receive})(${server.address().port}); if (VivaSync.version !== '${version}') throw Error('wrong mod version'); return result})()`, awaitPromise:true, returnByValue:true});
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    console.log(r.result.value);
  } finally {
    server.close(); ws?.close(); proc.kill(); await exited;
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
