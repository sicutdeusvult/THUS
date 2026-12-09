// Real browser smoke test with the CI runner's Chromium, using only Node's CDP client.
// No production RPC, wallet, network credentials or new npm dependency.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { makeReceipt } from '../server/evidence-receipt.mjs';
import { evidenceOf } from '../server/engine-view.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, description, ms = 30000) {
  const end = Date.now() + ms;
  let error;
  while (Date.now() < end) {
    try { const r = await fn(); if (r) return r; } catch (e) { error = e; }
    await sleep(100);
  }
  throw new Error('Timed out: ' + description, { cause: error });
}
const dir = await mkdtemp(path.join(tmpdir(), 'thus-evidence-browser-'));
const chromePath = process.env.CHROME_PATH;
if (!chromePath) throw new Error('Set CHROME_PATH to an installed Chromium/Chrome executable.');
const children = [];
let ws, browserCall, stage = 'starting preview', testError;
const exited = child => child.exitCode !== null || child.signalCode !== null;
async function stopChild(child) {
  // The Linux runner launches Chrome with several descendant processes. A dedicated
  // process group lets us stop the entire browser, not just its parent wrapper.
  const signal = name => {
    if (!child.pid) return;
    try { process.kill(-child.pid, name); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  };
  signal('SIGTERM');
  if (!exited(child)) await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(3000)]);
  signal('SIGKILL');
  if (!exited(child)) await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(3000)]);
}
try {
  const start = (command, args) => {
    const child = spawn(command,args,{stdio:['ignore','ignore','pipe'],detached:true});
    child.stderr.on('data', b=>process.stderr.write(b));
    child.on('error', e=>console.error(e.message));
    children.push(child); return child;
  };
  start(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort']);
  const origin = 'http://127.0.0.1:4173';
  await until(async()=> (await fetch(origin+'/evidence')).ok, 'Vite preview');
  stage='starting Chromium';
  const profile=path.join(dir,'profile');
  start(chromePath,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank']);
  const port=await until(async()=> (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0], 'Chromium debugging port');
  const target=await until(async()=> (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page' && x.webSocketDebuggerUrl), 'Chromium page');
  stage='connecting DevTools';
  ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('DevTools WebSocket connection timed out')),15000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    ws.addEventListener('error',e=>{clearTimeout(timer);reject(new Error('DevTools WebSocket connection failed: '+(e.message || 'unknown error')));},{once:true});
  });
  let id=0; const pending=new Map(), requests=[], exceptions=[];
  ws.addEventListener('message', ev=>{
    const msg=JSON.parse(ev.data);
    if(msg.id!==undefined){
      const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.timer);
      msg.error?p.reject(new Error(JSON.stringify(msg.error))):p.resolve(msg.result);
    } else if(msg.method==='Network.requestWillBeSent') requests.push(msg.params.request.url);
    else if(msg.method==='Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.text);
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const seq=++id;
    const timer=setTimeout(()=>{pending.delete(seq);reject(new Error('CDP timeout: '+method));},15000);
    pending.set(seq,{resolve,reject,timer});ws.send(JSON.stringify({id:seq,method,params}));
  });
  browserCall=call;
  const evaluate=async expression=>{
    const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  stage='loading standalone Evidence Explorer';
  await call('Page.enable');await call('Runtime.enable');await call('Network.enable');await call('DOM.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:origin+'/evidence'});
  await until(()=>evaluate("document.querySelector('#evidence-file') !== null"),'standalone Evidence Explorer');
  assert.match(await evaluate("document.querySelector('h1').textContent"),/Evidence Explorer/);
  assert.equal(await evaluate("window.isSecureContext && !!crypto.subtle"),true);
  // No API initialization should be needed to render or inspect a local file.
  assert.equal(requests.filter(u=>u.startsWith(origin+'/api/')).length,0);
  stage='preparing local receipt';
  const source='theorem trivialTrue : True := trivial\n-- <script>window.injected=true</script>\n';
  const pin=createHash('sha256').update(source).digest('hex');
  const coin={id:'thus-browser',name:'Thus',ticker:'THUS',mode:'mainnet',certificate:source,kernel:{backend:'lean'},lean:{checked:true},chain:{certificate:{sha256:pin}},createdAt:'2026-12-09'};
  const r=makeReceipt(evidenceOf(coin,null),source,{release:'0.7.0',toolchain:'sicutdeusvult/thus-lean:v4.36.0-thus.3',commit:'a'.repeat(40)});
  const fixture=path.join(dir,'evidence.json');
  await writeFile(fixture,JSON.stringify(r));
  // Wait for initial layout and fonts before taking the offline request baseline.
  await evaluate('document.fonts.ready.then(()=>true)');
  const baseline=requests.length;
  stage='inspecting local file offline';
  await call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  const document=await call('DOM.getDocument');
  const input=await call('DOM.querySelector',{nodeId:document.root.nodeId,selector:'#evidence-file'});
  await call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[fixture]});
  await until(()=>evaluate("!document.querySelector('button[type=submit]').disabled"),'file selected');
  await evaluate("document.querySelector('button[type=submit]').click()");
  await until(()=>evaluate("!!document.querySelector('[aria-label=\"Local verification result\"]')"),'local receipt result');
  stage='checking receipt findings and inert source';
  // innerText applies CSS text-transform:capitalize; assert the actual visible
  // result labels by textContent rather than presentation-dependent casing.
  const findings=await evaluate("Array.from(document.querySelectorAll('.local-findings strong.engine-state')).map(x=>({text:x.textContent,visible:x.getClientRects().length>0 && getComputedStyle(x).visibility==='visible'}))");
  assert.equal(findings.length,6);
  assert.ok(findings.every(x=>x.visible),'all six findings must be visible');
  assert.deepEqual(findings.map(x=>x.text),['Matches file digest','not supplied','matches record','Not run locally','Historical claim','Unsigned']);
  assert.equal(await evaluate("document.querySelector('.local-certificate').textContent"),source);
  assert.equal(await evaluate("document.querySelector('.local-certificate script') === null && !window.injected"),true);
  await evaluate("document.querySelectorAll('.local-details').forEach(x=>x.open=true)");
  stage='checking responsive layouts';
  for(const width of [320,390,768,1440]){
    await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    await sleep(100);
    const layout=await evaluate("({width:innerWidth, scroll:document.documentElement.scrollWidth})");
    assert.ok(layout.scroll<=layout.width+1, 'horizontal overflow at '+width+': '+JSON.stringify(layout));
  }
  assert.equal(requests.slice(baseline).filter(u=>/^https?:/.test(u)).length,0,'inspection attempted a network request');
  assert.equal(exceptions.length,0,exceptions.join('\n'));
  console.log('Evidence Explorer: real Chromium offline file inspection, inert Lean source, zero API requests and four viewport widths passed.');
  stage='loading standalone DEX Lab';
  await call('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await call('Page.navigate',{url:origin+'/dex-lab'});
  await until(()=>evaluate("document.querySelector('#dex-x') !== null"),'standalone DEX Lab');
  assert.match(await evaluate("document.querySelector('h1').textContent"),/DEX Lab/);
  assert.equal(requests.filter(u=>u.startsWith(origin+'/api/')).length,0);
  await evaluate('document.fonts.ready.then(()=>true)');
  const dexBaseline=requests.length;
  await call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await evaluate("document.querySelector('button[type=submit]').click()");
  await until(()=>evaluate("!!document.querySelector('[data-dex-value=\"Output units\"]')"),'DEX quote');
  assert.equal(await evaluate("document.querySelector('[data-dex-value=\"Output units\"]').textContent"),'180');
  assert.equal(await evaluate("document.querySelector('[data-dex-value=\"Input fee retained\"]').textContent"),'1');
  await evaluate("Array.from(document.querySelectorAll('button[aria-pressed]')).find(x=>x.textContent==='Proportional redemption').click()");
  await until(()=>evaluate("!!document.querySelector('#dex-shares')"),'redemption form');
  await evaluate("document.querySelector('button[type=submit]').click()");
  await until(()=>evaluate("!!document.querySelector('[data-dex-value=\"Redeem X units\"]')"),'DEX redemption');
  assert.equal(await evaluate("document.querySelector('[data-dex-value=\"Redeem X units\"]').textContent"),'300');
  assert.equal(await evaluate("document.querySelector('[data-dex-value=\"Redeem Y units\"]').textContent"),'600');
  stage='checking DEX Lab responsive layout';
  for(const width of [320,390,768,1440]){
    await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    await sleep(100);
    const layout=await evaluate("({width:innerWidth, scroll:document.documentElement.scrollWidth})");
    assert.ok(layout.scroll<=layout.width+1,'DEX Lab overflow at '+width+': '+JSON.stringify(layout));
  }
  assert.equal(requests.slice(dexBaseline).filter(u=>/^https?:/.test(u)).length,0,'DEX Lab attempted a network request');
  assert.equal(exceptions.length,0,exceptions.join('\n'));
  console.log('DEX Lab: real Chromium offline quote, redemption, zero API requests and four viewport widths passed.');

} catch (error) {
  testError = error;
  console.error('Evidence browser smoke failed during '+stage+':',error);
  throw error;
} finally {
  try {
    // Ask Chromium to close normally first. It may close the socket before
    // acknowledging Browser.close, so bound the request and then reap the group.
    if (browserCall && ws?.readyState === WebSocket.OPEN) {
      await Promise.race([browserCall('Browser.close').catch(()=>{}),sleep(1500)]);
    }
    ws?.close();
    await Promise.all(children.map(stopChild));
    await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  } catch (cleanupError) {
    console.error('Evidence browser cleanup failed:',cleanupError);
    if (!testError) throw cleanupError;
  }
}
