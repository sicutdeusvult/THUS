import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Keypair,PublicKey} from '@solana/web3.js';
import {verifyTreasuryConfig} from './fixed-recovery-recipient.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {LOADER_FINAL} from '../../server/chain/builds.mjs';
import {ORIGIN,RPC,tokenProgramData} from './observe-thus.mjs';
import {v2Targets} from './v2-vacancy.mjs';
import {CLOCK,SYSVAR_OWNER,MAX_CLOCK_SKEW_SECONDS,decodeFinalizedClock,
  splitCombined,inspectReleaseClock,inspectSyntheticClockFixture,captureReleaseClock} from './v2-release-clock.mjs';
const profile=JSON.parse(readFileSync(new URL('./confirmed-campaign.json',import.meta.url)));
const historic=JSON.parse(readFileSync(new URL('./thus-observed-asset.json',import.meta.url)));
const feeWallet=Keypair.fromSeed(Buffer.alloc(32,81)).publicKey.toBase58();
const system='11111111111111111111111111111111';
const code=Buffer.from([127,69,76,70,1,2,3,0]);
const pin={loader:LOADER_FINAL,programData:null,deploymentSlot:null,authority:null,
  rawSha256:createHash('sha256').update(code).digest('hex'),rawBytes:code.length};
const acc=(owner,b,executable=false)=>({owner,lamports:10000000,executable,data:[b.toString('base64'),'base64'],space:b.length});
const cfg=()=>({name:'THUS',mode:'mainnet',chain:{cluster:'mainnet',ready:true,platformMint:profile.mint,feeWallet}});
const slot=historic.contextSlot+20,epoch=1796990400;
const vacancy=Object.values(v2Targets(profile,feeWallet)).map(t=>t.address);
const treasury=verifyTreasuryConfig();
const addresses=[...vacancy,profile.mint,TOKEN_LEGACY,tokenProgramData(),CLOCK,treasury.treasuryTokenAccount];
const recipient=()=>{
  const b=Buffer.alloc(165);
  new PublicKey(treasury.mint).toBuffer().copy(b,0);
  new PublicKey(treasury.treasuryOwner).toBuffer().copy(b,32);
  b[108]=1;return acc(TOKEN_LEGACY,b);
};
const clock=(s=slot,t=epoch)=>{
  const b=Buffer.alloc(40);b.writeBigUInt64LE(BigInt(s));b.writeBigInt64LE(BigInt(t-1000),8);
  b.writeBigUInt64LE(100n,16);b.writeBigUInt64LE(101n,24);b.writeBigInt64LE(BigInt(t),32);return b;
};
function fixture(t=epoch){
  const m=Buffer.alloc(82);m.writeBigUInt64LE(BigInt(historic.mint.supplyRaw),36);m[44]=6;m[45]=1;
  return {schema:2,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date(t*1000).toISOString(),
    configBefore:cfg(),configAfter:cfg(),genesisBefore:GENESIS.mainnet,genesisAfter:GENESIS.mainnet,
    registry:{total:1,coins:[{id:'synthetic-review',name:'THUS',ticker:'THUS',mint:profile.mint,creator:feeWallet,
      mode:'mainnet',sample:false,platform:true,verified:true}]},
    firstFinalizedSlot:slot-1,lastFinalizedSlot:slot+1,addresses:[...addresses],
    batch:{context:{slot},value:[...Array(6).fill(null),acc(TOKEN_LEGACY,m),acc(LOADER_FINAL,code,true),null,
      acc(SYSVAR_OWNER,clock(slot,t)),recipient()]}};
}
const terms={schema:1,startUnixTimestamp:null};
const check=(raw=fixture(),t=terms)=>inspectSyntheticClockFixture(t,raw,pin);
test('combined snapshot projects both validators at the same slot and preserves exact account identities',async()=>{
  const f=fixture(),p=splitCombined(f),r=await check(f);
  assert.deepEqual(p.assetRaw.addresses,addresses.slice(6,9));
  assert.deepEqual(p.vacancyRaw.addresses,addresses.slice(0,6));
  assert.deepEqual(p.assetRaw.batch.value,f.batch.value.slice(6,9));
  assert.deepEqual(p.vacancyRaw.batch.value,f.batch.value.slice(0,6));
  assert.equal(p.assetRaw.batch.context.slot,p.vacancyRaw.batch.context.slot);
  assert.equal(r.clock.slot,String(slot));assert.equal(r.clock.unixTimestamp,epoch);
  assert.equal(r.clock.rawBytes,40);assert.equal(r.clock.epoch,'100');assert.equal(r.clock.leaderScheduleEpoch,'101');
  assert.equal(r.clock.rawSha256,createHash('sha256').update(clock()).digest('hex'));
  assert.equal(r.sameFinalizedAccountBatch,true);
  assert.equal(r.actualFinalizedClockChecked,false,'fixture cannot represent live evidence');
  assert.equal(r.actualTreasuryAccountObserved,false);
  assert.equal(r.treasuryPolicyMatched,true);assert.equal(r.treasuryKeyPossessionVerified,false);
  assert.equal(r.treasury.treasuryTokenAccount,treasury.treasuryTokenAccount);
  assert.equal(r.treasury.rawBytes,165);assert.equal(r.treasury.rawSha256,createHash('sha256').update(Buffer.from(f.batch.value[10].data[0],'base64')).digest('hex'));
  assert.equal(r.vacancyPolicyMatched,true);assert.equal(r.assetPolicyMatched,true);
  assert.deepEqual(r.terms,{activation:'firstSuccessfulFullyFundedBootstrapClock',startUnixTimestamp:null,endUnixTimestamp:null,durationSeconds:31536000});
  for(const k of ['programKeyRoleVerified','programKeyPossessionVerified','tokenPinIndependentlyReviewed','unspentRewardPolicyReviewed',
    'productionCompilationAllowed','productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved',
    'fundingApproved','authorityChangeApproved','immutabilityApproved'])assert.equal(r[k],false);
});
test('Clock owner, executable flag, exact 40-byte layout, slot, timestamp and canonical base64 required',()=>{
  const good=acc(SYSVAR_OWNER,clock());
  for(const a of [null,acc(system,clock()),acc(SYSVAR_OWNER,clock(),true),acc(SYSVAR_OWNER,clock().subarray(0,39)),
    acc(SYSVAR_OWNER,Buffer.concat([clock(),Buffer.alloc(1)])),acc(SYSVAR_OWNER,clock(slot-1)),
    acc(SYSVAR_OWNER,clock(slot,0)),acc(SYSVAR_OWNER,clock(slot,-1)),
    {...good,data:[good.data[0]+'\n','base64']},{...good,space:41},{...good,lamports:0}])
    assert.throws(()=>decodeFinalizedClock(a,slot,new Date(epoch*1000).toISOString()));
});
test('conservative skew boundary is explicit in both directions',()=>{
  const at=new Date(epoch*1000).toISOString();
  for(const sign of [-1,1]){
    const skew=sign*MAX_CLOCK_SKEW_SECONDS;
    assert.equal(decodeFinalizedClock(acc(SYSVAR_OWNER,clock(slot,epoch+skew)),slot,at).clockMinusCaptureSeconds,skew);
    assert.throws(()=>decodeFinalizedClock(acc(SYSVAR_OWNER,clock(slot,epoch+skew+sign)),slot,at),/skew limit/);
  }
});
test('automatic activation retains Clock skew gate, refuses scheduled dates and grants no approval',async()=>{
  const f=fixture();f.batch.value[9]=acc(SYSVAR_OWNER,clock(slot,epoch+5));
  const r=await check(f);
  assert.equal(r.clock.clockMinusCaptureSeconds,5);
  assert.deepEqual(r.terms,{activation:'firstSuccessfulFullyFundedBootstrapClock',startUnixTimestamp:null,
    endUnixTimestamp:null,durationSeconds:31536000});
  assert.equal(r.productionCompilationAllowed,false);assert.equal(r.mainnetDeploymentApproved,false);
  for(const t of [{schema:1,startUnixTimestamp:epoch+86405},{schema:1,startUnixTimestamp:epoch+86404},
    {schema:1,startUnixTimestamp:String(epoch+86405)},{schema:1,startUnixTimestamp:253402300799},
    {...terms,mainnetDeploymentApproved:true}])await assert.rejects(check(f,t));
  const behind=fixture();behind.batch.value[9]=acc(SYSVAR_OWNER,clock(slot,epoch-5));
  assert.equal((await check(behind)).clock.clockMinusCaptureSeconds,-5);
});
test('reject wrong genesis, stale slot, configuration drift, batch reordering or missing accounts',async()=>{
  for(const mutate of [f=>f.schema=1,f=>f.genesisBefore='other',f=>f.genesisAfter='other',
    f=>f.firstFinalizedSlot=historic.contextSlot-1,f=>f.lastFinalizedSlot=f.firstFinalizedSlot+151,
    f=>f.batch.context.slot=slot-2,f=>f.addresses.reverse(),f=>f.batch.value.pop(),
    f=>f.configAfter.chain.feeWallet=profile.mint,f=>f.registry.coins[0].platform=false]){
    const f=fixture();mutate(f);await assert.rejects(check(f));
  }
});
test('occupied deployment address, incompatible mint and raw Token drift are not successful preflight',async()=>{
  for(const mutate of [f=>f.batch.value[0]=acc(system,Buffer.alloc(0)),
    f=>f.batch.value[1]=acc(system,Buffer.alloc(0)),f=>f.batch.value[2]=acc(system,Buffer.alloc(1)),
    f=>{const b=Buffer.from(f.batch.value[6].data[0],'base64');b[0]=1;f.batch.value[6]=acc(TOKEN_LEGACY,b);},
    f=>{const b=Buffer.from(f.batch.value[6].data[0],'base64');b.writeBigUInt64LE(1n,36);f.batch.value[6]=acc(TOKEN_LEGACY,b);},
    f=>f.batch.value[7]=acc(LOADER_FINAL,Buffer.concat([code,Buffer.alloc(1)]),true)]){
    const f=fixture();mutate(f);await assert.rejects(check(f));
  }
  const absent=fixture();absent.batch.value[10]=null;
  await assert.rejects(check(absent),/fixed treasury ATA absent/);
  for(const offset of [0,32,72,108,109,121,129]){
    const f=fixture(),b=Buffer.from(f.batch.value[10].data[0],'base64');b[offset]^=1;
    f.batch.value[10]=acc(TOKEN_LEGACY,b);
    await assert.rejects(check(f),/fixed treasury ATA layout or authorities differ/);
  }
  const wrongOwner=fixture();wrongOwner.batch.value[10].owner=system;
  await assert.rejects(check(wrongOwner),/fixed treasury ATA layout or authorities differ/);
  await assert.rejects(inspectReleaseClock(terms,fixture()),/exact legacy Token dependency differs/);
});
test('capture sends only fixed public GETs and one finalized account batch',async()=>{
  const t=Math.floor(Date.now()/1000),f=fixture(t),calls=[];
  const raw=await captureReleaseClock(async(url,init)=>{
    assert.equal(init.redirect,'error');
    if(url===ORIGIN+'/api/config'){assert.equal(init.method,'GET');calls.push('config');return Response.json(cfg());}
    if(url===ORIGIN+'/api/coins?q='+profile.mint+'&limit=2'){assert.equal(init.method,'GET');calls.push('registry');return Response.json(f.registry);}
    assert.equal(url,RPC);assert.equal(init.method,'POST');
    const req=JSON.parse(init.body);calls.push(req.method);let result;
    if(req.method==='getGenesisHash'){assert.deepEqual(req.params,[]);result=GENESIS.mainnet;}
    else if(req.method==='getSlot'){assert.deepEqual(req.params,[{commitment:'finalized'}]);result=slot;}
    else if(req.method==='getMultipleAccounts'){
      assert.deepEqual(req.params,[addresses,{encoding:'base64',commitment:'finalized',minContextSlot:slot}]);
      result=f.batch;
    }else assert.fail('unexpected method');
    return Response.json({jsonrpc:'2.0',id:req.id,result});
  });
  assert.equal((await check(raw)).sameFinalizedAccountBatch,true);
  assert.deepEqual(raw.batch,f.batch);
  assert.deepEqual(calls,['config','registry','getGenesisHash','getSlot','getMultipleAccounts','getSlot','getGenesisHash','config']);
});
test('capture failures never turn into absence, clock or release success',async()=>{
  await assert.rejects(captureReleaseClock(async()=>new Response('',{status:429})),/429/);
  await assert.rejects(captureReleaseClock(async()=>{throw Error('private credential');}),
    e=>!e.message.includes('credential')&&/transport unavailable/.test(e.message));
  await assert.rejects(captureReleaseClock(async()=>Response.json({name:'wrong'})),/not reporting ready/);
});
