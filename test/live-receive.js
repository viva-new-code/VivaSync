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
      return [t.name, !!t.pinned, t.pinned ? members.sort() : members];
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
    if (group?.pinned) { actual.splice(0,2,...actual.slice(0,2).sort()); expected.splice(0,2,...expected.slice(0,2).sort()); }
    if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error(`strip: ${actual}; expected ${expected}`);
    if (group) {
      const members = live.slice(groupAt, groupAt+2);
      const [a,b] = members.map(t=>JSON.parse(t.vivExtData));
      if (!a.group || a.group !== b.group || a.fixedGroupTitle !== 'Spanish' ||
          !members.every(t=>t.pinned === group.pinned)) throw new Error('stack missing from strip');
    }
  }
  return 'PASS: peer note events reproduced creation, reorder, named stack and pinned stack';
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
