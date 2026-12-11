// Isolated CI rehearsal. DevTools intercepts every request. The service, wallet
// components and client intent verifier are real. No RPC transport is created.
import assert from 'node:assert/strict';
import path from 'node:path';
import bs58 from 'bs58';
import { Keypair, Transaction } from '@solana/web3.js';
import { build } from 'vite';
import { createFarmService } from '../server/chain/farm-service.mjs';

const slot = 480_000_000;
const blockhash = bs58.encode(Buffer.alloc(32, 137));
const json = data => ['application/json', JSON.stringify(data)];

async function compile(vector) {
  const bundle = await build({
    configFile:false, envFile:false, publicDir:false, logLevel:'error',
    esbuild:{jsx:'automatic'},
    define:{ __PORTAL_VECTOR__:JSON.stringify(vector), 'process.env.NODE_ENV':'"production"' },
    resolve:{alias:[
      {find:'@wallet-standard/app',replacement:path.resolve('tests/fixtures/farm-portal-standard.ts')},
      {find:/^buffer$/,replacement:'buffer/'},
    ]},
    build:{target:'es2020',write:false,lib:{entry:path.resolve('tests/fixtures/farm-portal.tsx'),formats:['es']},
      rollupOptions:{output:{inlineDynamicImports:true}}},
  });
  const chunks = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(r=>r.output).filter(x=>x.type==='chunk');
  assert.equal(chunks.length,1);
  const modules = Object.keys(chunks[0].modules);
  for (const suffix of ['/src/components/FarmWallet.tsx','/src/lib/app.tsx','/src/lib/farm-intent.mjs',
    '/tests/fixtures/farm-portal-standard.ts']) assert.ok(modules.some(m=>m.endsWith(suffix)),suffix);
  assert.ok(!modules.some(m=>m.includes('/node_modules/@wallet-standard/') || m.includes('/server/chain/')));
  return chunks[0].code;
}

export async function portalFixtures() {
  const signer = Keypair.generate();
  const owner = signer.publicKey.toBase58();
  const input = { owner, action:'deposit', nonce:'19', amountRaw:'300000000001' };
  const state = {
    owner, slot, now:86400, phase:'initialized', created:true, hasAta:true, balanceRaw:'500000000000',
    nextNonce:'19', position:null, totals:{ principalRaw:'0', freeRaw:'60000000000000', reservedRaw:'0',
      paidRaw:'0', recoveredRaw:'0' },
  };
  const observe = async (_conn, address, minSlot) => {
    assert.equal(address,owner);
    assert.ok(state.slot >= minSlot);
    return structuredClone(state);
  };
  const hash = async () => ({ context:{slot}, value:{blockhash,lastValidBlockHeight:1150} });
  const simulated = () => ({ context:{slot}, value:{err:null,unitsConsumed:50000} });

  // A separate service instance supplies the expected bytes before the browser
  // starts. Never export the signer, and never accept browser data for signing.
  const precompute = createFarmService({observe,conn:{
    getLatestBlockhashAndContext:hash, simulateTransaction:async()=>simulated(),
  }});
  const unsigned = (await precompute.prepare(input)).transaction;
  const tx = Transaction.from(Buffer.from(unsigned,'base64'));
  assert.equal(tx.recentBlockhash,blockhash);
  assert.equal(tx.instructions.length,1);
  assert.equal(Buffer.from(tx.instructions[0].data).toString('hex'),'01130000000000000001b864d945000000');
  tx.sign(signer);
  const signed = tx.serialize().toString('base64'), signature = bs58.encode(tx.signature);
  const js = await compile({ owner, unsigned, signed });
  const resources = new Map([
    ['/farm-portal-test',['text/html','<!doctype html><html><head><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/farm-portal.js"></script></body></html>']],
    ['/farm-portal.js',['text/javascript',js]],
    ['/api/config',json({mode:'mainnet',chain:{ready:true}})],
  ]);

  const calls = { prepare:0, submit:0, simulations:[], broadcast:0, status:0, receipt:0, positions:[] };
  const service = createFarmService({observe,conn:{
    getLatestBlockhashAndContext:hash, getBlockHeight:async()=>1000,
    async simulateTransaction(transaction,options) {
      const bytes = Buffer.from(transaction.serialize()).toString('base64');
      assert.equal(bytes,options.sigVerify ? signed : unsigned);
      assert.equal(options.replaceRecentBlockhash,false);
      calls.simulations.push(options.sigVerify);
      return simulated();
    },
    async sendRawTransaction(bytes,options) {
      assert.equal(++calls.broadcast,1);
      assert.equal(options.skipPreflight,false);
      assert.equal(Buffer.from(bytes).toString('base64'),signed);
      return signature;
    },
    async getSignatureStatuses(ids) {
      assert.deepEqual(ids,[signature]);
      assert.equal(calls.broadcast,1);
      if (++calls.status === 1) {
        return {context:{slot:slot+1},value:[{slot:slot+1,confirmationStatus:'confirmed',err:null}]};
      }
      // Only expose synthetic post-state once a finalized receipt was checked.
      Object.assign(state,{ slot:slot+1, balanceRaw:'199999999999', nextNonce:'20',
        position:{ nonce:'19', principalRaw:input.amountRaw, opened:86400, claimedRaw:'0', requested:null } });
      Object.assign(state.totals,{ principalRaw:input.amountRaw, freeRaw:'59890800000000', reservedRaw:'109200000000' });
      return {context:{slot:slot+2},value:[{slot:slot+1,confirmationStatus:'finalized',err:null}]};
    },
  }});

  let ticket;
  const receiptGate = Promise.withResolvers();
  async function reply(request) {
    const url = new URL(request.url);
    if (url.origin !== 'http://127.0.0.1:4174' || url.search) return null;
    if (request.method === 'GET') return resources.get(url.pathname) || null;
    if (request.method !== 'POST') return null;
    const data = request.postData ?? request.postDataEntries?.map(e=>Buffer.from(e.bytes,'base64').toString()).join('');
    if (!data) return null;
    const body = JSON.parse(data);
    switch (url.pathname) {
      case '/api/farm/position': {
        // The reader can require the slot of the last finalized receipt or
        // position it saw. A later change is first learned from this response.
        const minimum = Math.max(calls.status >= 2 ? slot+1 : slot, calls.positions.at(-1) ?? slot);
        assert.deepEqual(body,{owner,minSlot:minimum});
        const result = await service.position(body.owner,body.minSlot);
        calls.positions.push(result.slot);
        return json(result);
      }
      case '/api/farm/prepare':
        assert.equal(++calls.prepare,1);
        assert.deepEqual(body,input);
        ticket = await service.prepare(body);
        assert.equal(ticket.transaction,unsigned);
        return json(ticket);
      case '/api/farm/submit':
        assert.equal(++calls.submit,1);
        assert.deepEqual(body,{ id:ticket.id, signed });
        return json(await service.submit(body));
      case '/api/farm/receipt':
        assert.equal(++calls.receipt,1);
        assert.deepEqual(body,{signature,lastValidBlockHeight:1150});
        await receiptGate.promise;
        return json(await service.receipt(body.signature,body.lastValidBlockHeight));
      default: return null;
    }
  }
  function closeTokenAccount() {
    state.hasAta = false;
    state.balanceRaw = '0';
    state.position.requested = state.now;
    state.now += 86400;
    state.slot++;
  }
  return {reply,calls,signature,owner,closeTokenAccount,releaseReceipt:receiptGate.resolve};
}

export async function testPortal({portal,evaluate,edit,until}) {
  const click = async selector => {
    const node = 'document.querySelector('+JSON.stringify(selector)+')';
    await until(()=>evaluate(node+'?.disabled===false'),'Farm portal '+selector,12000);
    await evaluate(node+'.click()');
  };
  const body = () => evaluate('document.body.innerText');
  await click('#farm-connect');
  await click('button.wallet-choice');
  await until(()=>evaluate('!!document.getElementById("deposit-amount")'),'position loaded',10000);
  const listeners = () => evaluate('document.documentElement.dataset.farmListeners');
  const disconnectFirst = () => evaluate('document.dispatchEvent(new Event("farm-first-disconnect"))');
  assert.equal(await listeners(),'1');
  await disconnectFirst();
  await until(()=>evaluate('document.getElementById("farm-connect")?.textContent === "Connect wallet"'),'wallet disconnected',5000);
  assert.equal(await listeners(),'0');
  await click('#farm-connect');
  await click('button.wallet-choice');
  await until(()=>evaluate('!!document.getElementById("deposit-amount")'),'position after reconnect',10000);
  await disconnectFirst();
  assert.equal(await listeners(),'1');
  assert.match(await body(),/500,000 THUS/);
  assert.equal(portal.calls.prepare,0);
  await edit('deposit-amount','300000.000001');
  await click('#deposit');
  try {
    await until(async()=>portal.calls.status===1 && (await body()).includes('Awaiting finality'), 'confirmed deposit waits for finality',12000);
    assert.equal(await evaluate("document.getElementById('deposit').matches(':disabled')"),true);
    await evaluate("document.getElementById('deposit').click()");
    assert.equal(portal.calls.broadcast,1);
    // Hold the original receipt in the component while modeling newer same-owner storage.
    const key = JSON.stringify('thus-farm-pending-'+portal.owner);
    const newer = 'Y'.repeat(80);
    assert.equal(await evaluate('JSON.parse(sessionStorage.getItem('+key+')).signature'),portal.signature);
    await evaluate('sessionStorage.setItem('+key+',JSON.stringify({signature:"'+newer+'",lastValidBlockHeight:1200}))');
    portal.releaseReceipt();
    await until(async()=>portal.calls.positions.includes(slot+1) && (await body()).includes('300,000.000001 THUS'),
      'finalized deposit visible in refreshed position',15000);
    assert.equal(await evaluate('JSON.parse(sessionStorage.getItem('+key+')).signature'),newer);
    await evaluate('sessionStorage.removeItem('+key+')');
  } catch (error) {
    console.error('Farm portal mock counts',portal.calls,'rendered state',(await body()).slice(0,600));
    throw error;
  }
  assert.ok((await body()).includes(portal.signature));
  assert.match(await body(),/Transaction finalized/);
  assert.match(await body(),/199,999\.999999 THUS/);
  assert.equal(await evaluate('document.documentElement.dataset.farmReviews'),'1');
  assert.equal(await evaluate('window.walletCalls'),0);
  assert.equal(portal.calls.prepare,1);
  assert.equal(portal.calls.submit,1);
  assert.deepEqual(portal.calls.simulations,[false,true]);
  assert.equal(portal.calls.broadcast,1);
  assert.equal(portal.calls.receipt,1);
  assert.equal(portal.calls.status,2);
  assert.equal(portal.calls.positions[0],slot);
  assert.equal(portal.calls.positions.at(-1),slot+1);
  portal.closeTokenAccount();
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Refresh position').click()");
  await until(async()=> (await body()).includes('Restore your associated THUS token account'), 'missing THUS account');
  assert.equal(portal.calls.positions.at(-1),slot+2);
  const summary = await body();
  assert.match(summary,/300,000\.000001 THUS/);
  assert.match(summary,/Unclaimed rewards\s+300 THUS/);
  assert.match(summary,/Withdrawal available in 6d 0h 0m 0s/);
  assert.doesNotMatch(summary,/Wallet balance/);
  for (const id of ['claim','exit']) {
    assert.equal(await evaluate("document.getElementById('"+id+"').matches(':disabled')"),true);
    await evaluate("document.getElementById('"+id+"').click()");
  }
  assert.equal(portal.calls.prepare,1);
  assert.equal(portal.calls.broadcast,1);
  console.log('Farm recovery view passed with principal, rewards and deadline visible and actions disabled.');
  console.log('Farm portal passed with one isolated signature, exact pre/post simulation bytes, one mock broadcast and finalized position refresh.');
}
