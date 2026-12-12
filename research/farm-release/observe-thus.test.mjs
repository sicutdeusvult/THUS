import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey} from '@solana/web3.js';
import {captureAsset,verifyAssetObservation,tokenProgramData,ORIGIN,RPC} from './observe-thus.mjs';
import {TOKEN_LEGACY,TOKEN_2022} from '../../server/chain/guard.mjs';
import {LOADER_FINAL,LOADER_UPGRADEABLE,PROGRAM_DATA_HEAD} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
const pk=n=>Keypair.fromSeed(Buffer.alloc(32,n)).publicKey.toBase58();
const mint=pk(30),creator=pk(31),pd=tokenProgramData();
const code=Buffer.from([127,69,76,70,1,2,3,0,0]); // mock bytes, not real ELF
const data=Buffer.alloc(82);data[44]=6;data[45]=1;data.writeBigUInt64LE(123456789n,36);
const acc=(owner,b,executable=false)=>({owner,lamports:10000000,executable,data:[b.toString('base64'),'base64'],space:b.length});
const cfg=()=>({name:'THUS',mode:'mainnet',chain:{cluster:'mainnet',ready:true,platformMint:mint,feeWallet:creator}});
const row=()=>({id:'local-mock',name:'THUS',ticker:'THUS',mint,creator,mode:'mainnet',sample:false,platform:true,verified:true});
const fixture=()=>({schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:'2026-12-10T00:00:00Z',
  configBefore:cfg(),configAfter:cfg(),registry:{total:1,coins:[row()]},
  genesisBefore:GENESIS.mainnet,genesisAfter:GENESIS.mainnet,firstFinalizedSlot:100,lastFinalizedSlot:102,
  addresses:[mint,TOKEN_LEGACY,pd],batch:{context:{slot:101},value:[acc(TOKEN_LEGACY,data),acc(LOADER_FINAL,code,true),null]}});
test('exact selected platform mint, supply and raw legacy token identity',async()=>{
  const r=await verifyAssetObservation(fixture());
  assert.equal(r.mint.mint,mint);assert.equal(r.mint.decimals,6);assert.equal(r.mint.supply,'123456789');
  assert.equal(r.observedTokenProgramPin.rawSha256,createHash('sha256').update(code).digest('hex'));
  assert.equal(r.observedTokenProgramPin.rawBytes,code.length);assert.equal(r.assetPolicyMatched,true);
  for(const k of ['tokenPinIndependentlyReviewed','productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'])assert.equal(r[k],false);
});
test('reject ticker lookalikes, non-platform rows, duplicates, creator mismatch and config drift',async()=>{
  for(const mutate of [o=>o.registry.coins[0].mint=pk(32),o=>o.registry.coins[0].platform=false,
    o=>o.registry.coins[0].ticker='thus',o=>o.registry.coins[0].creator=pk(32),
    o=>o.registry.total=2,o=>o.configAfter.chain.platformMint=pk(32),o=>o.configBefore.mode='devnet',
    o=>o.configBefore.chain.ready=false]){
    const o=fixture();mutate(o);await assert.rejects(verifyAssetObservation(o));
  }
});
test('reject stale, regressed, non-mainnet, wrong batch identity and incomplete data',async()=>{
  for(const mutate of [o=>o.lastFinalizedSlot=252,o=>o.batch.context.slot=99,
    o=>o.genesisAfter=GENESIS.devnet,o=>o.addresses.reverse(),o=>o.batch.value.pop(),
    o=>o.batch.value[0].data[0]+='\n',o=>o.batch.value[0].space=83]){
    const o=fixture();mutate(o);await assert.rejects(verifyAssetObservation(o));
  }
});
test('unsafe authorities or zero supply produce explicit blockers, not approval',async()=>{
  for(const [offset,label] of [[0,'mint authority present'],[46,'freeze authority present']]){
    const o=fixture(),m=Buffer.from(data);m[offset]=1;new PublicKey(pk(32)).toBuffer().copy(m,offset+4);
    o.batch.value[0]=acc(TOKEN_LEGACY,m);
    const r=await verifyAssetObservation(o);assert.equal(r.assetPolicyMatched,false);assert.deepEqual(r.blockers,[label]);
  }
  const o=fixture(),m=Buffer.from(data);m.writeBigUInt64LE(0n,36);o.batch.value[0]=acc(TOKEN_LEGACY,m);
  assert.deepEqual((await verifyAssetObservation(o)).blockers,['mint supply is zero']);
});
test('reject Token-2022, extensions, malformed or missing mint',async()=>{
  for(const a of [null,acc(TOKEN_2022,data),acc(TOKEN_LEGACY,Buffer.concat([data,Buffer.alloc(1)])),acc(TOKEN_LEGACY,data,true)]){
    const o=fixture();o.batch.value[0]=a;await assert.rejects(verifyAssetObservation(o));
  }
});
test('canonical upgradeable token ProgramData and authority observed from one batch',async()=>{
  const o=fixture(),p=Buffer.alloc(36),h=Buffer.alloc(PROGRAM_DATA_HEAD);
  p.writeUInt32LE(2);new PublicKey(pd).toBuffer().copy(p,4);h.writeUInt32LE(3);h.writeBigUInt64LE(70n,4);
  o.batch.value[1]=acc(LOADER_UPGRADEABLE,p,true);
  o.batch.value[2]=acc(LOADER_UPGRADEABLE,Buffer.concat([h,code]));
  let r=await verifyAssetObservation(o);assert.equal(r.observedTokenProgramPin.programData,pd);
  assert.equal(r.observedTokenProgramPin.deploymentSlot,70);assert.equal(r.assetPolicyMatched,true);
  h[12]=1;new PublicKey(pk(32)).toBuffer().copy(h,13);
  o.batch.value[2]=acc(LOADER_UPGRADEABLE,Buffer.concat([h,code]));
  r=await verifyAssetObservation(o);assert.equal(r.assetPolicyMatched,false);
  assert.deepEqual(r.blockers,['token program upgrade authority present']);
  p[4]^=1;o.batch.value[1]=acc(LOADER_UPGRADEABLE,p,true);
  await assert.rejects(verifyAssetObservation(o));
});
test('missing ELF magic or invalid loader rejected; trailing raw bytes not normalized',async()=>{
  const o=fixture();o.batch.value[1]=acc(LOADER_FINAL,Buffer.from([1,2,3]),true);
  await assert.rejects(verifyAssetObservation(o),/ELF/);
  const b=fixture();b.batch.value[1]=acc(LOADER_FINAL,Buffer.concat([code,Buffer.alloc(1)]),true);
  assert.notEqual((await verifyAssetObservation(b)).observedTokenProgramPin.rawSha256,(await verifyAssetObservation(fixture())).observedTokenProgramPin.rawSha256);
});
test('capture sends only fixed public GETs and finalized RPC read methods',async()=>{
  const f=fixture(),calls=[];
  const impl=async(url,init)=>{
    calls.push([url,init.method]);assert.equal(init.redirect,'error');
    if(url===ORIGIN+'/api/config')return Response.json(cfg());
    if(url===ORIGIN+'/api/coins?q='+mint+'&limit=2')return Response.json(f.registry);
    assert.equal(url,RPC);assert.equal(init.method,'POST');
    const j=JSON.parse(init.body);let result;
    if(j.method==='getGenesisHash'){assert.deepEqual(j.params,[]);result=GENESIS.mainnet;}
    else if(j.method==='getSlot'){assert.deepEqual(j.params,[{commitment:'finalized'}]);result=101;}
    else if(j.method==='getMultipleAccounts'){
      assert.deepEqual(j.params,[f.addresses,{encoding:'base64',commitment:'finalized',minContextSlot:101}]);result=f.batch;
    }else assert.fail('unexpected RPC method');
    return Response.json({jsonrpc:'2.0',id:j.id,result});
  };
  const raw=await captureAsset(impl);const report=await verifyAssetObservation(raw);
  assert.equal(report.assetPolicyMatched,true);assert.equal(calls.length,8);
});
test('public HTTP and RPC failures fail closed without fallback or secret error leakage',async()=>{
  await assert.rejects(captureAsset(async()=>new Response('',{status:429})),/HTTP 429/);
  await assert.rejects(captureAsset(async()=>{throw new Error('private endpoint secret');}),e=>!e.message.includes('secret')&&/transport unavailable/.test(e.message));
});
