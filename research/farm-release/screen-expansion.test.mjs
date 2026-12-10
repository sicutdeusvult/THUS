import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {inspectExpansion,captureExpansion,ADDRESSES,ASSETS,HISTORICAL} from './screen-expansion.mjs';
import {RPC} from './observe-thus.mjs';
import {TOKEN_LEGACY,TOKEN_2022} from '../../server/chain/guard.mjs';
import {LOADER_FINAL} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
const code=Buffer.from([127,69,76,70,1,2,3,0]);
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin={loader:LOADER_FINAL,programData:null,deploymentSlot:null,authority:null,rawSha256:sha(code),rawBytes:code.length};
const data=(s=1000n,dec=6)=>{const b=Buffer.alloc(82);b.writeBigUInt64LE(s,36);b[44]=dec;b[45]=1;return b;};
const acc=(owner,b,executable=false)=>({owner,lamports:10000000,executable,data:[b.toString('base64'),'base64'],space:b.length});
const fixture=()=>({schema:1,rpcEndpoint:RPC,commitment:'finalized',observedAt:'2026-12-10T12:20:00Z',
  genesisBefore:GENESIS.mainnet,genesisAfter:GENESIS.mainnet,firstFinalizedSlot:100,lastFinalizedSlot:102,
  addresses:[...ADDRESSES],batch:{context:{slot:101},value:[
    acc(TOKEN_LEGACY,data(BigInt(HISTORICAL.mint.supplyRaw))),
    acc(TOKEN_LEGACY,data()),acc(TOKEN_LEGACY,data()),acc(TOKEN_LEGACY,data(1000n,9)),
    acc(TOKEN_LEGACY,data(0n,9)),acc(LOADER_FINAL,code,true),null]}});
const check=o=>inspectExpansion(o,pin);
test('ordinary candidates separate from native and bridged policies, only THUS selected',async()=>{
  const r=await check(fixture());
  assert.deepEqual(r.assets.map(x=>x.status),[
    'ordinary-mint-policy-matched','ordinary-mint-policy-matched','ordinary-mint-policy-matched','ordinary-mint-policy-matched',
    'requires-native-sol-model','requires-bridge-review']);
  assert.equal(r.firstReleaseAsset,'THUS');assert.ok(r.assets.every(x=>x.productionApproved===false));
  assert.equal(r.assets.filter(x=>x.selectedForFirstRelease).length,1);
  assert.equal(r.mainnetDeploymentApproved,false);
  assert.equal(r.tokenPinIndependentlyReviewed,false);
});
test('optional active mint/freeze authorities block only that candidate',async()=>{
  const o=fixture(),m=data();m[0]=1;m[46]=1;
  o.batch.value[1]=acc(TOKEN_LEGACY,m);
  const r=await check(o);assert.equal(r.assets[0].status,'ordinary-mint-policy-matched');
  assert.equal(r.assets[1].status,'asset-policy-blocked');assert.equal(r.assets[1].blockers.length,2);
});
test('optional Token-2022, missing or extended layouts cannot pass ordinary policy',async()=>{
  const o=fixture();o.batch.value[1]=acc(TOKEN_2022,data());o.batch.value[2]=null;
  o.batch.value[3]=acc(TOKEN_LEGACY,Buffer.concat([data(),Buffer.alloc(1)]));
  const r=await check(o);assert.ok(r.assets.slice(1,4).every(a=>a.status==='unsupported-mint'));
});
test('THUS mint drift blocks inventory, but legitimate lower supply is observed',async()=>{
  const o=fixture();o.batch.value[0]=acc(TOKEN_LEGACY,data(BigInt(HISTORICAL.mint.supplyRaw)+1n));
  await assert.rejects(check(o),/THUS asset/);
  o.batch.value[0]=acc(TOKEN_LEGACY,data(BigInt(HISTORICAL.mint.supplyRaw)-1n));
  assert.equal((await check(o)).assets[0].status,'ordinary-mint-policy-matched');
  o.batch.value[0]=acc(TOKEN_LEGACY,data(1n,7));await assert.rejects(check(o),/THUS asset/);
});
test('raw dependency drift including one trailing byte is rejected',async()=>{
  const o=fixture();o.batch.value[5]=acc(LOADER_FINAL,Buffer.concat([code,Buffer.alloc(1)]),true);
  await assert.rejects(check(o),/dependency differs/);
  await assert.rejects(inspectExpansion(fixture()),/dependency differs/);
});
test('wrong genesis, stale slot, substituted address or malformed bytes fail closed',async()=>{
  for(const change of [o=>o.genesisAfter=GENESIS.devnet,o=>o.lastFinalizedSlot=252,
    o=>o.addresses[1]=o.addresses[0],o=>o.batch.value.pop(),o=>o.batch.value[1].data[0]+='\n']){
    const o=fixture();change(o);await assert.rejects(check(o));
  }
});
test('public capture uses exactly five read calls and the fixed batch',async()=>{
  const f=fixture(),calls=[];
  const raw=await captureExpansion(async(url,init)=>{
    assert.equal(url,RPC);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
    const req=JSON.parse(init.body);calls.push(req.method);let result;
    if(req.method==='getGenesisHash')result=GENESIS.mainnet;
    else if(req.method==='getSlot'){assert.deepEqual(req.params,[{commitment:'finalized'}]);result=101;}
    else if(req.method==='getMultipleAccounts'){
      assert.deepEqual(req.params,[ADDRESSES,{encoding:'base64',commitment:'finalized',minContextSlot:101}]);result=f.batch;
    }else assert.fail('unexpected method');
    return Response.json({jsonrpc:'2.0',id:req.id,result});
  });
  assert.equal((await check(raw)).firstReleaseAsset,'THUS');
  assert.deepEqual(calls,['getGenesisHash','getSlot','getMultipleAccounts','getSlot','getGenesisHash']);
});
test('429 or transport errors do not fall back or emit a success report',async()=>{
  await assert.rejects(captureExpansion(async()=>new Response('',{status:429})),/HTTP 429/);
  await assert.rejects(captureExpansion(async()=>{throw Error('private credential');}),e=>e.message==='public RPC transport unavailable');
});
