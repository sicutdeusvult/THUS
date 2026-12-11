// Real browser smoke test with the CI runner's Chromium, using only Node's CDP client.
// No production RPC, wallet, network credentials or new npm dependency.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { portalFixtures, testPortal } from './farm-portal-test.mjs';
import { walletFixtures, rehearse } from './farm-wallet-rehearsal.mjs';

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
const dir = await mkdtemp(path.join(tmpdir(), 'thus-farm-browser-'));
const chromePath = process.env.CHROME_PATH;
if (!chromePath) throw new Error('Set CHROME_PATH to an installed Chromium/Chrome executable.');
const children = [];
let ws, browserCall, stage = 'starting preview', testError;
const exceptions = [];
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
  start(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4174','--strictPort']);
  const origin = 'http://127.0.0.1:4174';
  await until(async()=> (await fetch(origin+'/farm')).ok, 'Vite preview');
  stage='starting Chromium';
  const profile=path.join(dir,'profile');
  start(chromePath,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank']);
  const port=await until(async()=> (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0], 'Chromium debugging port');
  const target=await until(async()=> (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page' && x.webSocketDebuggerUrl), 'Chromium page');
  stage='connecting DevTools';
  ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('DevTools WebSocket connection timed out')),15000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    ws.addEventListener('error',e=>{clearTimeout(timer);reject(new Error('DevTools WebSocket connection failed: '+(e.message || 'unknown error')));},{once:true});
  });
  let id=0; const pending=new Map(), blocked=[];
  ws.addEventListener('message', ev=>{
    const msg=JSON.parse(ev.data);
    if(msg.id!==undefined){
      const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.timer);
      msg.error?p.reject(new Error(JSON.stringify(msg.error))):p.resolve(msg.result);
    } else if(msg.method==='Fetch.requestPaused'){
      intercept(msg.params).catch(error=>exceptions.push(error.message));
    } else if(msg.method==='Network.webSocketCreated') blocked.push(msg.params.url);
    else if(msg.method==='Runtime.exceptionThrown') exceptions.push(
      (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0,500));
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
  // Serve status fixtures through DevTools. No API request reaches Vite's proxy.
  const fixture={
    schema:1,scope:'mainnet-finalized',walletEnabled:false,depositsEnabled:false,programMatch:true,
    slot:479983690,observedAt:'2026-12-11T00:02:00.000Z',phase:'uninitialized',startUnix:null,
    clockUnix:1760000000,totals:null,
  };
  // A deposit of 300,000.000001 on day zero, with the first day's 300 THUS claimed.
  const clockUnix=1796947200;
  const active={...fixture,phase:'initialized',walletEnabled:true,depositsEnabled:true,clockUnix,startUnix:clockUnix-86400,totals:{
    principalRaw:'300000000001',freeRaw:'59890500000000',paidRaw:'300000000',
    reservedRaw:'109200000000',recoveredRaw:'0',
  }};
  const expired={...active,depositsEnabled:false,startUnix:clockUnix-31536000};
  const fixtures={
    valid:fixture,invalid:{...fixture,depositsEnabled:true},missing:{},active,expired,
    premature:{...fixture,walletEnabled:true},
    inconsistent:{...active,walletEnabled:false}, late:{...expired,depositsEnabled:true},
    mismatch:{...active,totals:{...active.totals,freeRaw:'59890500000001'}},
    closed:{...expired,phase:'closed',walletEnabled:false,totals:{
      principalRaw:'0',freeRaw:'0',paidRaw:'109500000000',reservedRaw:'0',recoveredRaw:'59890500000000',
    }},
  };
  // Only the Markets side of a navigation test gets the application shell.
  const markets=new Map([
    ['/api/config',{mode:'mainnet',chain:{ready:true},menu:{block0Bps:100},
      kernel:{backend:'mirror'},proofs:{checked:null},links:{},samples:false}],
    ['/api/coins',{coins:[],total:0}],
    ['/api/relist',{listed:[],running:false}],
  ]);
  let scenario, statusReads=0, allowMarkets=false, rehearsal, portal;
  async function intercept({requestId,request,resourceType}) {
    const url=new URL(request.url);
    if(portal){
      let reply;
      try {
        if (url.origin===origin) reply=await portal.reply(request);
      } catch (error) {
        exceptions.push(error.message);
        console.error('Farm fixture failure',url.pathname,error.message.slice(0,300));
      }
      if(!reply){
        blocked.push(request.method+' '+url.href);
        return call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
      }
      return call('Fetch.fulfillRequest',{requestId,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:reply[0]},{name:'Cache-Control',value:'no-store'}],
        body:Buffer.from(reply[1]).toString('base64')});
    }
    if(rehearsal){
      const fixture=request.method==='GET' && url.origin===origin && !url.search && rehearsal.resources.get(url.pathname);
      if(!fixture){
        blocked.push(request.method+' '+url.href);
        return call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
      }
      return call('Fetch.fulfillRequest',{requestId,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:fixture[0]},{name:'Cache-Control',value:'no-store'}],
        body:Buffer.from(fixture[1]).toString('base64')});
    }
    if((scenario==='active'||scenario==='expired') && request.method==='GET' && url.href===origin+'/api/config'){
      return call('Fetch.fulfillRequest',{requestId,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Cache-Control',value:'no-store'}],
        body:Buffer.from(JSON.stringify({mode:'mainnet',chain:{ready:true}})).toString('base64')});
    }
    if(allowMarkets && request.method==='GET' && url.origin===origin && markets.has(url.pathname)){
      return call('Fetch.fulfillRequest',{requestId,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:'application/json'}],
        body:Buffer.from(JSON.stringify(markets.get(url.pathname))).toString('base64')});
    }
    if(request.method==='GET' && url.href===origin+'/api/farm/status'){
      statusReads++;
      const data=fixtures[scenario];
      return call('Fetch.fulfillRequest',{
        requestId,responseCode:scenario==='missing'?503:200,
        responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Cache-Control',value:'no-store'}],
        body:Buffer.from(JSON.stringify(scenario==='missing'?{}:data)).toString('base64'),
      });
    }
    if(request.method==='GET' && url.origin===origin && !/^\/api(?:\/|$)/.test(url.pathname)
        && !['Fetch','XHR','Ping','EventSource'].includes(resourceType)){
      return call('Fetch.continueRequest',{requestId});
    }
    blocked.push(request.method+' '+request.url);
    return call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
  }
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Network.setCacheDisabled',{cacheDisabled:true});
  await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await call('Page.addScriptToEvaluateOnNewDocument',{source:"window.walletCalls=0; window.solana={connect(){window.walletCalls++;throw Error('Unexpected wallet connection')}};"});
  // Bypass React's own value tracker, then dispatch the same event as user input.
  const edit=(id,value)=>evaluate('('+function(id,value){
    const input=document.getElementById(id);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }.toString()+')('+JSON.stringify(id)+','+JSON.stringify(value)+')');
  const estimate=()=>evaluate("document.getElementById('farm-preview-result')?.innerText || ''");
  const previewVisible=()=>evaluate("!!document.getElementById('farm-preview')?.getClientRects().length");
  const noDashboard=()=>evaluate("document.querySelector('#farm-ledger,#farm-preview')===null");
  const noWallet=()=>evaluate("document.querySelector('#farm-connect,.farm-participant,[role=dialog]')===null");
  const refresh=()=>evaluate("document.querySelector('[aria-labelledby=farm-status] button').click()");
  for(const [route,mode,width] of [
    ['/farm','valid',1440], ['/farm/','valid',320], ['/farm','active',320],
    ['/farm/','expired',390], ['/farm','closed',1440],
    ['/farm','premature',390], ['/farm','inconsistent',768], ['/farm','late',1440],
    ['/farm','missing',390], ['/farm/','invalid',768],
  ]){
    scenario=mode;
    stage=route+' '+mode+' at '+width+'px';
    const before=statusReads;
    await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<768});
    await call('Page.navigate',{url:origin+route});
    const status="document.querySelector('[aria-labelledby=farm-status] [role=status]')?.innerText || ''";
    const expected={valid:/Awaiting initialization/i,active:/Farm initialized/i,
      expired:/Reward period ended/i,closed:/Farm closed/i}[mode] || /Status unavailable/i;
    await until(async()=>statusReads>before && expected.test(await evaluate(status)),stage,12000);
    const eligible=mode==='active'||mode==='expired';
    if(eligible) await until(()=>evaluate("!!document.getElementById('farm-connect')?.getClientRects().length"),'participant controls '+mode,12000);
    await evaluate('document.fonts.ready.then(()=>true)');

    const result=await evaluate("({path:location.pathname,title:document.querySelector('h1').innerText,text:document.body.innerText,forms:document.forms.length,wallet:window.walletCalls,width:innerWidth,scroll:document.documentElement.scrollWidth})");
    assert.equal(result.path,route);
    assert.match(result.title,/Farm/i);
    assert.match(result.text,mode==='active'?/Manage your position/i:/Deposits unavailable/i);
    if(eligible) {
      assert.match(result.text,/connect wallet/i);
      assert.equal(await evaluate("!!document.querySelector('[role=dialog]')"),false);
      await evaluate("document.getElementById('farm-connect').click()");
      await until(()=>evaluate("document.querySelector('[role=dialog]')?.innerText.includes('No wallet answered')"),'wallet sheet');
      assert.equal(await evaluate('document.forms.length'),0);
      await evaluate("document.querySelector('[role=dialog] .btn-text').click()");
      await until(()=>evaluate("!document.querySelector('[role=dialog]')"),'close wallet sheet');
    } else {
      assert.doesNotMatch(result.text,/connect (?:a |your )?wallet/i);
      assert.equal(await noWallet(),true);
    }
    assert.equal(result.forms,0);
    assert.equal(await previewVisible(),mode==='valid'||mode==='active');
    if(mode==='valid'){
      assert.match(result.text,/No confirmed start date/i);
      assert.ok(result.text.includes(String(fixture.slot)));
      const reads=statusReads;
      assert.deepEqual(await evaluate("['farm-amount','farm-days'].map(id=>document.getElementById(id).value)"),['300000','30']);
      assert.match(await estimate(),/\b11,100\s+THUS\b/);
      await edit('farm-amount','500000.000001');
      assert.equal(await evaluate("document.getElementById('farm-amount').getAttribute('aria-invalid')"),'true');
      assert.doesNotMatch(await estimate(),/\b11,100\s+THUS\b/);
      await edit('farm-amount','400000');
      assert.match(await estimate(),/\b14,800\s+THUS\b/);
      await edit('farm-days','31');
      assert.match(await estimate(),/\b15,200\s+THUS\b/);
      assert.equal(statusReads,reads,'Local edits must not fetch status');
    } else if(['active','expired','closed'].includes(mode)){
      const ledger=await evaluate("document.getElementById('farm-ledger').innerText");
      if(mode==='closed'){
        assert.match(ledger,/Recovered/i);
        assert.match(ledger,/\b59,890,500\s+THUS\b/);
      } else {
        assert.match(ledger,/\b300,000\.000001\s+THUS\b/);
      }
      if(mode==='active'){
        scenario='mismatch';
        const reads=statusReads;
        await refresh();
        await until(async()=>statusReads>reads && /Status unavailable/i.test(await evaluate(status)),'one raw unit mismatch',12000);
        assert.equal(await noDashboard(),true,'Invalid refresh must clear the previous ledger and preview');
        assert.equal(await noWallet(),true,'Invalid refresh must unmount participant controls');
        assert.ok(!(await evaluate('document.body.innerText')).includes(String(fixture.slot)));
      }
    } else {
      assert.ok(!result.text.includes(String(fixture.slot)));
      assert.equal(await noDashboard(),true);
    }
    if(mode==='missing'){
      scenario='valid';
      const reads=statusReads;
      await refresh();
      await until(async()=>statusReads>reads && /Awaiting initialization/i.test(await evaluate(status)),'refresh after missing status',12000);
      assert.match(await evaluate("document.getElementById('farm-availability').innerText"),/Deposits unavailable/i);
    }
    assert.equal(result.wallet,0);
    assert.equal(await evaluate('window.walletCalls'),0);
    assert.ok(result.scroll<=width+1 && result.width<=width+1,'Horizontal overflow during '+stage);
    assert.ok(await evaluate('document.documentElement.scrollWidth')<=width+1,'Horizontal overflow after updates during '+stage);
    assert.deepEqual(blocked,[],'Unexpected network requests: '+JSON.stringify(blocked));
    assert.deepEqual(exceptions,[]);
  }
  console.log('Farm passed in local Chromium on both routes across four viewports with valid, unavailable and invalid status fixtures.');
  console.log('Farm ledger and local reward preview passed across activation, expiry, recovery and one-unit mismatch.');
  console.log('Farm release routing passed for inactive, initialized, expired, closed and inconsistent states without wallet calls.');
  // Check the computed accessible name, keyboard focus and actual hit target.
  // Use Enter on desktop and a tap in the mobile layout.
  async function follow(selector,name,mobile){
    await evaluate('document.fonts.ready.then(()=>true)');
    const link='document.querySelector('+JSON.stringify(selector)+')';
    const point=await evaluate('('+function(a){
      if(!a || a.tabIndex<0) return null;
      const r=a.getBoundingClientRect();
      const x=r.left+r.width/2, y=r.top+r.height/2;
      if(!r.width || !r.height || !a.contains(document.elementFromPoint(x,y))) return null;
      a.focus();
      return document.activeElement===a ? {x,y} : null;
    }.toString()+')('+link+')');
    assert.ok(point,'Missing, obscured or unfocusable link '+selector);
    const {result}=await call('Runtime.evaluate',{expression:link});
    const {nodes}=await call('Accessibility.getPartialAXTree',{objectId:result.objectId,fetchRelatives:false});
    assert.equal(nodes[0].role.value,'link');
    assert.equal(nodes[0].name.value.trim().toLowerCase(),name.toLowerCase());
    if(mobile){
      await call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
      await call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    } else {
      for(const type of ['keyDown','keyUp']){
        await call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      }
    }
  }
  const waitMarkets=()=>until(()=>evaluate("location.pathname==='/' && !!document.querySelector('.page-market .empty')"),stage,12000);
  const backLink='a[href="/"][aria-label="Back to markets"]';
  // A bad status response on a direct visit must not trap the visitor.
  stage='leaving standalone Farm after invalid status';
  allowMarkets=true;
  await follow(backLink,'Back to markets',false);
  await waitMarkets();
  scenario='valid';
  for(const [width,nav] of [[1440,'.sidenav'],[390,'.bottombar']]){
    const mobile=width<768;
    stage='Markets to Farm via '+nav;
    await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile});
    await call('Emulation.setTouchEmulationEnabled',{enabled:mobile});
    allowMarkets=true;
    await call('Page.navigate',{url:origin+'/'});
    await waitMarkets();
    const before=statusReads;
    allowMarkets=false;
    await follow(nav+' a[href="/farm"]','Farm',mobile);
    await until(async()=>statusReads>before && await evaluate("location.pathname==='/farm' && /Awaiting initialization/i.test(document.body.innerText)"),stage,12000);
    assert.match(await evaluate('document.body.innerText'),/Deposits unavailable/i);
    assert.equal(await evaluate("document.querySelector('form,.btn-wallet') === null && window.walletCalls===0"),true);
    const current=nav+' a[href="/farm"][aria-current="page"]';
    assert.equal(await evaluate('!!document.querySelector('+JSON.stringify(current)+')?.getClientRects().length'),true);
    stage='Farm back to Markets at '+width+'px';
    allowMarkets=true;
    await follow(backLink,'Back to markets',mobile);
    await waitMarkets();
    assert.equal(await evaluate('window.walletCalls'),0);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(exceptions,[]);
  }
  console.log('Markets and Farm round trips passed with desktop keyboard and mobile touch navigation.');
  stage='isolated wallet rehearsal';
  rehearsal=await walletFixtures();
  await call('Page.navigate',{url:origin+'/farm-offline'});
  await rehearse({evaluate,edit,until,byAction:rehearsal.byAction});
  assert.deepEqual(blocked,[]);
  assert.deepEqual(exceptions,[]);
  console.log('Farm wallet rehearsal passed using the real provider and an unsigned mock. Create, decline, deposit, claim, request, early refusal and exit matched without submission.');
  stage='isolated signed Farm integration';
  portal=await portalFixtures();
  await call('Page.navigate',{url:origin+'/farm-portal-test'});
  await testPortal({portal,evaluate,edit,until});
  assert.deepEqual(blocked,[]);
  assert.deepEqual(exceptions,[]);
} catch (error) {
  testError = error;
  console.error('Farm browser smoke failed during '+stage+':',error, exceptions.slice(0,3));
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
    console.error('Farm browser cleanup failed:',cleanupError);
    if (!testError) throw cleanupError;
  }
}
