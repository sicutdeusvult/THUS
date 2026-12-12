import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Keypair,PublicKey} from '@solana/web3.js';
import {bindSource,readBaseline} from './bind-source.mjs';
import {inspectCandidate} from './preflight.mjs';
import {TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {LOADER_FINAL} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const root=new URL('../',import.meta.url);
const pk=n=>Keypair.fromSeed(Buffer.alloc(32,n)).publicKey.toBase58();
const code=Buffer.from([1,2,3,0,0]); // purely synthetic loader observation
async function fixture(){
  const c={schema:1,cluster:'mainnet',programId:pk(25),mint:pk(26),decimals:6,
    expectedSupplyRaw:'1000000',farmId:'17',startSlot:'1000',endSlot:'1100',
    rateNum:'2',rateDen:'10000',plannedRewardBudgetRaw:'20000',minimumLeadSlots:'50',
    tokenProgramPin:{loader:LOADER_FINAL,programData:null,deploymentSlot:null,authority:null,rawSha256:sha(code),rawBytes:code.length}};
  const m=Buffer.alloc(82);m.writeBigUInt64LE(1000000n,36);m[44]=6;m[45]=1;
  const acc=(owner,data,executable=false)=>({owner:new PublicKey(owner),data,executable,lamports:10000000});
  const accounts=new Map([[TOKEN_LEGACY,acc(LOADER_FINAL,code,true)],[c.mint,acc(TOKEN_LEGACY,m)]]);
  const conn={async getGenesisHash(){return GENESIS.mainnet;},async getSlot(){return 100;},
    async getAccountInfoAndContext(k){return {context:{slot:100},value:accounts.get(k.toBase58())??null};},
    async getMultipleAccountsInfoAndContext(ks){return {context:{slot:100},value:ks.map(k=>accounts.get(k.toBase58())??null)};}};
  return {c,obs:await inspectCandidate(conn,c),base:readBaseline(root)};
}
test('exact source binding is deterministic and all approval fields stay false',async()=>{
  const {c,obs,base}=await fixture(),a=bindSource(c,obs,base),b=bindSource(c,obs,base);
  assert.deepEqual(a,b);assert.equal(a.manifest.configuration.decimals,6);
  assert.equal(a.manifest.configuration.farmId,'17');
  for(const k of ['productionCompilationAllowed','productionExecutableVerified','independentReviewComplete',
    'mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'])assert.equal(a.manifest[k],false);
  assert.match(a.sources['native-invocation.rs'],/const RELEASE_DECIMALS:u8=6;/);
  assert.match(a.sources['native-invocation.rs'],/const RELEASE_OBSERVED_SUPPLY_CEILING:u64=1000000;/);
  assert.match(a.sources['native-invocation.rs'],/supply>0 && supply<=RELEASE_OBSERVED_SUPPLY_CEILING/);
  assert.equal(a.manifest.initializationSupplyPolicy,'positive-and-at-most-reviewed-observation');
  assert.match(a.sources['native-invocation.rs'],/const LOCAL_FARM_ID:u64=17;/);
  assert.match(a.sources['native-invocation.rs'],/release_terms\(&f\)\?/);
  assert.match(a.sources['runtime-entry.rs'],/data.push\(RELEASE_DECIMALS\)/);
  assert.match(a.sources['runtime-entry.rs'],/release_terms\(&f\).map_err/);
  assert.match(a.sources['native-plan.rs'],/compile_error!\("production source draft/);
  for(const [name,s] of Object.entries(a.sources))assert.equal(sha(s),a.manifest.sources[name]);
});
test('configuration change, wrong address or changed raw dependency rejects',async()=>{
  const {c,obs,base}=await fixture();
  for(const v of [{...c,rateNum:'3'},{...c,programId:pk(27)},{...c,decimals:7}])
    assert.throws(()=>bindSource(v,obs,base),/observation/);
  for(const v of [{...obs,addresses:{...obs.addresses,farm:pk(28)}},
    {...obs,tokenProgram:{...obs.tokenProgram,rawSha256:'0'.repeat(64)}}])
    assert.throws(()=>bindSource(c,v,base));
});
test('unsigned observation cannot authorize a build or deployment',async()=>{
  const {c,obs,base}=await fixture();
  for(const k of ['productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved',
    'fundingApproved','authorityChangeApproved','immutabilityApproved'])
    assert.throws(()=>bindSource(c,{...obs,[k]:true},base),/cannot grant approval/);
});
test('missing observation, stale slot, unsafe mint, malformed target reject',async()=>{
  const {c,obs,base}=await fixture();
  for(const v of [null,{...obs,lastFinalizedSlot:251},{...obs,mint:{...obs.mint,freezeAuthority:pk(28)}},
    {...obs,targets:{...obs.targets,farm:{state:'occupied',lamports:'1'}}}])
    assert.throws(()=>bindSource(c,v,base));
});
test('source drift and incomplete production configuration reject',async()=>{
  const {c,obs,base}=await fixture();
  assert.throws(()=>bindSource(c,obs,{...base,'runtime-entry.rs':base['runtime-entry.rs']+'\n'}),/source bytes differ/);
  assert.throws(()=>bindSource({...c,mint:null},obs,base),/explicit canonical address/);
});
test('generated nonzero-decimal profile passes only its native tests and cannot compile normally',async()=>{
  const {c,obs,base}=await fixture(),out=bindSource(c,obs,base);
  const d=mkdtempSync(join(tmpdir(),'thus-profile-'));
  try{
    for(const [name,s] of Object.entries(out.sources))writeFileSync(join(d,name),s);
    const rust=process.env.THUS_PROFILE_RUSTC;assert.ok(rust,'pinned host rustc path required');
    const run=args=>spawnSync(rust,args,{cwd:d,encoding:'utf8',timeout:60000});
    const compiled=run(['--edition=2021','--test','native-plan.rs','-o','profile-tests']);
    assert.equal(compiled.status,0,compiled.stderr);
    const checked=spawnSync(join(d,'profile-tests'),['release_profile_tests::','--test-threads=1'],{cwd:d,encoding:'utf8',timeout:30000});
    assert.equal(checked.status,0,checked.stderr+'\n'+checked.stdout);
    assert.match(checked.stdout,/2 passed; 0 failed/);
    const blocked=run(['--edition=2021','--crate-type=lib','native-plan.rs','-o','blocked.rlib']);
    assert.notEqual(blocked.status,0);
    assert.match(blocked.stderr,/production source draft: separate configuration, code and security review required/);
  }finally{rmSync(d,{recursive:true,force:true});}
});
