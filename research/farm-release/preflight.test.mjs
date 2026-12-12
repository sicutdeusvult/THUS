import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey} from '@solana/web3.js';
import {candidateConfig,inspectCandidate,readOnlyFetch} from './preflight.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {TOKEN_LEGACY,TOKEN_2022} from '../../server/chain/guard.mjs';
import {LOADER_FINAL,LOADER_UPGRADEABLE} from '../../server/chain/builds.mjs';

const pk=n=>Keypair.fromSeed(Buffer.alloc(32,n)).publicKey.toBase58();
const sys='11111111111111111111111111111111';
const sha=b=>createHash('sha256').update(b).digest('hex');
const code=Buffer.from([1,2,3,0,0]); // mock loader bytes, not a real executable
const account=(owner,data,executable=false,lamports=10000000)=>({owner:new PublicKey(owner),data,executable,lamports});
function config(){
  return {schema:1,cluster:'mainnet',programId:pk(21),mint:pk(22),decimals:6,
    expectedSupplyRaw:'1000000000',farmId:'0',startSlot:'1000',endSlot:'1100',
    rateNum:'1',rateDen:'10000',plannedRewardBudgetRaw:'1000000',minimumLeadSlots:'50',
    tokenProgramPin:{loader:LOADER_FINAL,programData:null,deploymentSlot:null,authority:null,rawSha256:sha(code),rawBytes:code.length}};
}
function mintData(){const b=Buffer.alloc(82);b.writeBigUInt64LE(1000000000n,36);b[44]=6;b[45]=1;return b;}
function mock(c=config()){
  const {addresses}=candidateConfig(c);
  const s={c,addresses,genesis:GENESIS.mainnet,slot:100,calls:[],accounts:new Map([
    [TOKEN_LEGACY,account(LOADER_FINAL,Buffer.from(code),true)],
    [c.mint,account(TOKEN_LEGACY,mintData())]
  ])};
  s.conn={
    async getGenesisHash(){s.calls.push('genesis');return s.genesis;},
    async getSlot(commitment){assert.equal(commitment,'finalized');s.calls.push('slot');return s.slot;},
    async getAccountInfoAndContext(k,opts){assert.equal(opts.commitment,'finalized');assert.ok(s.slot>=opts.minContextSlot);
      s.calls.push('one');return {context:{slot:s.slot},value:s.accounts.get(k.toBase58())??null};},
    async getMultipleAccountsInfoAndContext(ks,opts){assert.equal(opts.commitment,'finalized');assert.ok(s.slot>=opts.minContextSlot);
      s.calls.push('many');return {context:{slot:s.slot},value:ks.map(k=>s.accounts.get(k.toBase58())??null)};}
  };
  return s;
}
test('exact explicit production candidate observation is never deployment approval',async()=>{
  const s=mock();s.accounts.set(s.addresses.rewards,account(sys,Buffer.alloc(0)));
  const r=await inspectCandidate(s.conn,s.c);
  assert.equal(r.configurationMatchesObservation,true);
  for(const k of ['productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'])assert.equal(r[k],false);
  assert.equal(r.mint.supply,'1000000000');assert.equal(r.mint.decimals,6);
  assert.equal(r.fullSupplyRewardRaw,'10000000');
  assert.equal(r.targets.rewards.state,'system-prefunded-empty');
  assert.equal(r.targets.farm.state,'absent');
  assert.deepEqual(s.calls,['genesis','slot','one','many','slot','genesis']);
});
test('incomplete config and fixture identities reject before any RPC',async()=>{
  for(const c of [{...config(),mint:null},{...config(),mint:'11111111111111111111111111111112'},
    {...config(),programId:new PublicKey(Buffer.alloc(32,9)).toBase58()},{...config(),programId:config().mint},
    {...config(),extra:'ignored?'}]){
    const s=mock();await assert.rejects(inspectCandidate(s.conn,c));assert.deepEqual(s.calls,[]);
  }
});
test('u64 terms, budgets and conservative overflow policy',()=>{
  for(const patch of [{rateDen:'0'},{endSlot:'1000'},{expectedSupplyRaw:'18446744073709551616'},
    {plannedRewardBudgetRaw:'1000000001'},{rateNum:1},{minimumLeadSlots:'0'},
    {rateNum:'18446744073709551615',rateDen:'1'}])assert.throws(()=>candidateConfig({...config(),...patch}));
});
test('wrong genesis and insufficient lead fail closed',async()=>{
  const s=mock();s.genesis=GENESIS.devnet;
  await assert.rejects(inspectCandidate(s.conn,s.c),/genesis/);
  const t=mock();t.slot=980;await assert.rejects(inspectCandidate(t.conn,t.c),/lead/);
});
test('mint authorities, decimals, supply, unsupported owner/extension rejected',async()=>{
  for(const alter of [
    b=>{b[0]=1;return b;},b=>{b[46]=1;return b;},b=>{b[44]=9;return b;},
    b=>{b.writeBigUInt64LE(1n,36);return b;},b=>Buffer.concat([b,Buffer.alloc(1)])
  ]){
    const s=mock();s.accounts.set(s.c.mint,account(TOKEN_LEGACY,alter(mintData())));
    await assert.rejects(inspectCandidate(s.conn,s.c));
  }
  const s=mock();s.accounts.set(s.c.mint,account(TOKEN_2022,mintData()));
  await assert.rejects(inspectCandidate(s.conn,s.c));
});
test('raw token padding drift cannot pass normalized comparison',async()=>{
  const s=mock();s.accounts.set(TOKEN_LEGACY,account(LOADER_FINAL,Buffer.concat([code,Buffer.alloc(1)]),true));
  await assert.rejects(inspectCandidate(s.conn,s.c),/rawSha256/);
});
test('canonical token ProgramData pin and absent upgrade authority checked',async()=>{
  const pd=PublicKey.findProgramAddressSync([new PublicKey(TOKEN_LEGACY).toBuffer()],new PublicKey(LOADER_UPGRADEABLE))[0];
  const c=config();c.tokenProgramPin={...c.tokenProgramPin,loader:LOADER_UPGRADEABLE,programData:pd.toBase58(),deploymentSlot:70};
  const s=mock(c),p=Buffer.alloc(36),h=Buffer.alloc(45);p.writeUInt32LE(2);pd.toBuffer().copy(p,4);h.writeUInt32LE(3);h.writeBigUInt64LE(70n,4);
  s.accounts.set(TOKEN_LEGACY,account(LOADER_UPGRADEABLE,p,true));
  s.accounts.set(pd.toBase58(),account(LOADER_UPGRADEABLE,Buffer.concat([h,code])));
  assert.equal((await inspectCandidate(s.conn,c)).tokenProgram.programData,pd.toBase58());
  h[12]=1;new PublicKey(pk(23)).toBuffer().copy(h,13);
  s.accounts.set(pd.toBase58(),account(LOADER_UPGRADEABLE,Buffer.concat([h,code])));
  await assert.rejects(inspectCandidate(s.conn,c),/authority/);
  c.tokenProgramPin.authority=pk(23);
  await assert.rejects(inspectCandidate(s.conn,c),/mutable token dependency/);
  c.tokenProgramPin.programData=pk(24);
  assert.throws(()=>candidateConfig(c),/noncanonical/);
});
test('occupied program, ProgramData, or invalid prefunded vault rejected',async()=>{
  for(const n of ['program','programData','farm','authority','principal','rewards']){
    const s=mock();s.accounts.set(s.addresses[n],account(sys,n==='program'||n==='programData'?Buffer.alloc(0):Buffer.from([0])));
    await assert.rejects(inspectCandidate(s.conn,s.c),/occupied/);
  }
});
test('stale or regressed context and incomplete batch rejected',async()=>{
  for(const mode of ['stale','regressed','short']){
    const s=mock(),old=s.conn.getMultipleAccountsInfoAndContext;
    s.conn.getMultipleAccountsInfoAndContext=async(...args)=>{
      const r=await old(...args);
      if(mode==='stale')s.slot+=151;
      if(mode==='regressed')r.context.slot--;
      if(mode==='short')r.value.pop();
      return r;
    };
    await assert.rejects(inspectCandidate(s.conn,s.c));
  }
});
test('changed genesis and RPC failure cannot return match or leak error details',async()=>{
  const s=mock(),old=s.conn.getMultipleAccountsInfoAndContext;
  s.conn.getMultipleAccountsInfoAndContext=async(...args)=>{const r=await old(...args);s.genesis=GENESIS.devnet;return r;};
  await assert.rejects(inspectCandidate(s.conn,s.c),/genesis changed/);
  const t=mock();t.conn.getAccountInfoAndContext=async()=>{throw Error('SECRET endpoint token');};
  await assert.rejects(inspectCandidate(t.conn,t.c),e=>!e.message.includes('SECRET')&&/unavailable/.test(e.message));
});
test('transport admits only four read methods, refuses writes and redirects',async()=>{
  const seen=[];const f=readOnlyFetch(async(url,init)=>{seen.push({url,init});return 'ok';});
  for(const method of ['getGenesisHash','getSlot','getAccountInfo','getMultipleAccounts'])
    assert.equal(await f('https://example.invalid',{method:'POST',body:JSON.stringify({method})}),'ok');
  for(const method of ['sendTransaction','simulateTransaction','requestAirdrop'])
    await assert.rejects(f('https://example.invalid',{method:'POST',body:JSON.stringify({method})}),/not allowed/);
  await assert.rejects(f('https://example.invalid',{method:'POST',body:'[]'}),/not allowed/);
  assert.equal(seen.length,4);assert.ok(seen.every(x=>x.init.redirect==='error'));
});
