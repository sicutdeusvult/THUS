// CI only. The production app never imports the screen or the mock wallet.
// Compile in memory, serve only from the isolated DevTools session, and reject
// every request other than the two test resources and a synthetic config.
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'vite';
import { TEST_OWNER, unsignedFarmAction } from '../tests/fixtures/farm-actions.mjs';

export async function walletFixtures() {
  const tx = {};
  const byAction = {};
  for (const action of ['create', 'deposit', 'claim', 'request', 'exit']) {
    const id = action === 'create' ? 0n : 19n;
    const amount = action === 'deposit' ? 300_000_000_001n : 0n;
    byAction[action] = tx[[action,id,amount].join('/')] = unsignedFarmAction(action, id, amount);
  }
  const bundle = await build({
    configFile:false, envFile:false, publicDir:false, logLevel:'error',
    esbuild:{jsx:'automatic'},
    define:{__OWNER__:JSON.stringify(TEST_OWNER), __FIXTURES__:JSON.stringify(tx), 'process.env.NODE_ENV':'"production"'},
    resolve:{alias:{'@wallet-standard/app':path.resolve('tests/fixtures/farm-standard.ts')}},
    build:{target:'es2020',write:false,lib:{entry:path.resolve('tests/fixtures/farm-screen.tsx'),formats:['es']}},
  });
  const chunks = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(r => r.output).filter(x=>x.type==='chunk');
  assert.equal(chunks.length,1);
  const modules=Object.keys(chunks[0].modules);
  assert.ok(modules.some(m=>m.endsWith('/src/lib/app.tsx')));
  assert.ok(modules.some(m=>m.endsWith('/tests/fixtures/farm-standard.ts')));
  assert.ok(!modules.some(m=>m.includes('/node_modules/@wallet-standard/')));
  const resources = new Map([
    ['/farm-offline', ['text/html','<!doctype html><html><head><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/mock-wallet.js"></script></body></html>']],
    ['/mock-wallet.js', ['text/javascript', chunks[0].code]],
    ['/api/config', ['application/json',JSON.stringify({ mode:'devnet' })]],
  ]);
  return { resources, byAction };
}

export async function rehearse({evaluate, edit, until, byAction}) {
  const click=async id=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
  const enabled=async id=>evaluate('document.getElementById('+JSON.stringify(id)+')?.disabled===false');
  const review=async id=>{
    await until(()=>enabled(id),'enabled '+id);
    await click(id);
    await until(async()=>await evaluate("document.getElementById('last')?.textContent")===id,'review '+id,5000);
  };
  const calls=()=>evaluate("JSON.parse(document.getElementById('calls').textContent)");
  const body=()=>evaluate("document.body.innerText");
  await until(()=>enabled('connect'),'mock registry',8000);
  await click('connect');
  await review('create');
  await edit('deposit-amount','500000.000001');
  assert.equal(await enabled('deposit'),false);
  await edit('deposit-amount','300000.000001');
  await click('decline');
  await click('deposit');
  await until(()=>evaluate("!!document.querySelector('[role=alert]')"),'declined deposit',5000);
  assert.deepEqual(await calls(), [byAction.create,byAction.deposit]);
  assert.match(await body(),/500,000 THUS/);
  await review('deposit');
  assert.match(await body(),/199,999\.999999 THUS/);
  assert.equal(await enabled('claim'),false);
  await click('day');
  await review('claim');
  assert.match(await body(),/200,299\.999999 THUS/);
  assert.equal(await enabled('claim'),false);
  await review('request');
  assert.equal(await enabled('request'),false);
  await click('almost');
  await until(()=>evaluate("document.getElementById('countdown')?.innerText.endsWith(' 1s')"),'one second before exit',5000);
  assert.equal(await enabled('exit'),false);
  await click('exit');
  assert.equal((await calls()).length,5);
  await click('second');
  await review('exit');
  assert.match(await body(),/502,400 THUS/);
  assert.equal(await enabled('exit'),false);
  assert.deepEqual(await calls(),['create','deposit','deposit','claim','request','exit'].map(k=>byAction[k]));
  assert.equal(await evaluate('window.walletCalls'),0);
}
