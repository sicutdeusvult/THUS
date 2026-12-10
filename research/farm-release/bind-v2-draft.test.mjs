import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PublicKey,Keypair} from '@solana/web3.js';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {LOADER_FINAL} from '../../server/chain/builds.mjs';
import {ORIGIN,RPC,tokenProgramData} from './observe-thus.mjs';
import {v2Targets} from './v2-vacancy.mjs';
import {readV2Baseline,verifyV2ObservationPair,bindV2Draft,bindV2SyntheticReviewFixture} from './bind-v2-draft.mjs';
const profile=JSON.parse(readFileSync(new URL('./confirmed-campaign.json',import.meta.url)));
const historic=JSON.parse(readFileSync(new URL('./thus-observed-asset.json',import.meta.url)));
const feeWallet=Keypair.fromSeed(Buffer.alloc(32,81)).publicKey.toBase58();
const pk=s=>new PublicKey(s),rustKey=s=>'['+Array.from(pk(s).toBytes()).join(',')+']';
const code=Buffer.from([127,69,76,70,1,2,3,0]);
const pin={loader:LOADER_FINAL,programData:null,deploymentSlot:null,authority:null,
  rawSha256:createHash('sha256').update(code).digest('hex'),rawBytes:code.length};
const acc=(owner,b,executable=false)=>({owner,lamports:10000000,executable,data:[b.toString('base64'),'base64'],space:b.length});
const cfg=()=>({name:'THUS',mode:'mainnet',chain:{cluster:'mainnet',ready:true,platformMint:profile.mint,feeWallet}});
const start=1796990400,slot=historic.contextSlot+20;
const base=()=>({schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date(start*1000).toISOString(),
  configBefore:cfg(),configAfter:cfg(),genesisBefore:GENESIS.mainnet,genesisAfter:GENESIS.mainnet,
  firstFinalizedSlot:slot-1,lastFinalizedSlot:slot+1});
function fixture(){
  const m=Buffer.alloc(82);m.writeBigUInt64LE(BigInt(historic.mint.supplyRaw),36);m[44]=6;m[45]=1;
  const asset={...base(),registry:{total:1,coins:[{id:'synthetic-review',name:'THUS',ticker:'THUS',mint:profile.mint,
    creator:feeWallet,mode:'mainnet',sample:false,platform:true,verified:true}]},
    addresses:[profile.mint,TOKEN_LEGACY,tokenProgramData()],
    batch:{context:{slot},value:[acc(TOKEN_LEGACY,m),acc(LOADER_FINAL,code,true),null]}};
  const vacancy={...base(),addresses:Object.values(v2Targets(profile,feeWallet)).map(t=>t.address),
    batch:{context:{slot},value:Array(6).fill(null)}};
  return {asset,vacancy};
}
const input={schema:1,startUnixTimestamp:null};
const bind=async(c=input,f=fixture(),files=readV2Baseline())=>bindV2SyntheticReviewFixture(c,f.asset,f.vacancy,pin,files);
test('exact verified local baseline, identity substitutions, automatic activation and unconditional build guard',async()=>{
  const files=readV2Baseline(),a=await bind(input,fixture(),files),b=await bind(input,fixture(),files);
  assert.deepEqual(a,b);assert.equal(Object.keys(a.sources).length,8);
  const invocation=a.sources['native-invocation.rs'];
  assert.ok(invocation.includes('const PROGRAM:Key='+rustKey(profile.proposedProgramId)+';'));
  assert.ok(invocation.includes('const MINT:Key='+rustKey(profile.mint)+';'));
  const localInvocation=files['research/farm-v2/native-invocation.rs'].toString('utf8');
  assert.equal(invocation,localInvocation
    .replace('const PROGRAM:Key=[10;32]; // local synthetic identity, not proposed production key',
      'const PROGRAM:Key='+rustKey(profile.proposedProgramId)+'; // proposed production identity; source review only')
    .replace('const MINT:Key={let mut k=[0;32];k[31]=1;k};','const MINT:Key='+rustKey(profile.mint)+';'));
  assert.ok(a.sources['sbf-root.rs'].includes('compile_error!("V2 production source review only; separate reviewed build required");'));
  for(const name of ['native-policy.rs','native-lifecycle.rs','runtime-entry.rs','runtime-lifecycle.rs','native-terminal.rs','runtime-terminal.rs'])
    assert.equal(a.sources[name],files['research/farm-v2/'+name].toString('utf8'));
  assert.deepEqual(a.manifest.terms,{activation:'firstSuccessfulFullyFundedBootstrapClock',startUnixTimestamp:null,endUnixTimestamp:null,durationSeconds:31536000});
  assert.equal(a.manifest.baselineLocalElf.bytes,135248);
  assert.equal(a.manifest.treasuryRecovery.treasuryOwner,'SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD');
  assert.equal(a.manifest.treasuryRecovery.treasuryTokenAccount,'Fw8B6zYswVJ61pWkjYZmSXw25MNXaSXuK3P5x9DFQphh');
  assert.equal(a.manifest.recoveryDevelopmentApproved,true);assert.equal(a.manifest.actualFinalizedClockChecked,false);
  for(const k of ['programKeyRoleVerified','programKeyPossessionVerified','unspentRewardPolicyReviewed','productionCompilationAllowed',
    'productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'])
    assert.equal(a.manifest[k],false);
});
test('all scheduled dates reject; automatic activation preserves the non-buildable guard',async()=>{
  const d=await bind();
  assert.match(d.sources['sbf-root.rs'],/compile_error!/);
  for(const c of [{schema:1,startUnixTimestamp:start+86400},{schema:1,startUnixTimestamp:start+86399},
    {schema:1,startUnixTimestamp:'1797076800'},{schema:1,startUnixTimestamp:0},
    {schema:1,startUnixTimestamp:-1},{schema:1,startUnixTimestamp:253402300799},
    {schema:1},{...input,mainnetDeploymentApproved:true}])await assert.rejects(bind(c));
});
test('tampered source or dependency bytes cannot be bound',async()=>{
  for(const name of ['research/farm-v2/native-policy.rs','research/farm-v2/native-invocation.rs',
    'research/farm-v2/sbf-root.rs','research/farm-v2/native-terminal.rs','research/farm-v2/runtime-terminal.rs',
    'research/farm-release/treasury-recovery-config.json','research/farm-sbf/Cargo.lock','research/farm-sbf/source-review-approval.json']){
    const files=readV2Baseline();files[name]=Buffer.concat([files[name],Buffer.from('\n')]);
    await assert.rejects(bind(input,fixture(),files),/local source identity differs/);
  }
});
test('production binder rejects a synthetic dependency even with valid vacancy',async()=>{
  const f=fixture();await assert.rejects(bindV2Draft(input,f.asset,f.vacancy),/exact legacy Token dependency differs/);
});
test('asset authority or occupied program rejects raw evidence; no report booleans substitute',async()=>{
  for(const name of ['authority','occupied','supply']){
    const f=fixture();
    if(name==='authority'){const b=Buffer.from(f.asset.batch.value[0].data[0],'base64');b[0]=1;f.asset.batch.value[0]=acc(TOKEN_LEGACY,b);}
    if(name==='occupied')f.vacancy.batch.value[0]=acc('11111111111111111111111111111111',Buffer.alloc(0));
    if(name==='supply'){const b=Buffer.from(f.asset.batch.value[0].data[0],'base64');b.writeBigUInt64LE(60000000000000n,36);f.asset.batch.value[0]=acc(TOKEN_LEGACY,b);}
    await assert.rejects(bind(input,f));
  }
  await assert.rejects(bindV2Draft(input,{assetPolicyMatched:true},{vacancyPolicyMatched:true}));
});
test('separate observations must have matching launchpad identity and bounded slot/time window',async()=>{
  for(const modify of [f=>{f.vacancy.configBefore.chain.feeWallet=profile.mint;f.vacancy.configAfter.chain.feeWallet=profile.mint;},
    f=>{f.vacancy.firstFinalizedSlot+=151;f.vacancy.lastFinalizedSlot+=151;f.vacancy.batch.context.slot+=151;},
    f=>{f.vacancy.observedAt=new Date((start+121)*1000).toISOString();}]){
    const f=fixture();modify(f);await assert.rejects(verifyV2ObservationPair(f.asset,f.vacancy,pin));
  }
});
