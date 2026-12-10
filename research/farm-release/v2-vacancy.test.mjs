import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey,Keypair} from '@solana/web3.js';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {ORIGIN,RPC} from './observe-thus.mjs';
import {v2Targets,verifyVacancy,captureVacancy} from './v2-vacancy.mjs';
const profile=JSON.parse(readFileSync(new URL('./confirmed-campaign.json',import.meta.url)));
const feeWallet=Keypair.fromSeed(Buffer.alloc(32,81)).publicKey.toBase58(),system='11111111111111111111111111111111';
const config=()=>({name:'THUS',mode:'mainnet',chain:{cluster:'mainnet',ready:true,platformMint:profile.mint,feeWallet}});
const targets=v2Targets(profile,feeWallet);
const keys=Object.values(targets).map(t=>t.address);
const fixture=()=>({schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:'2026-12-10T00:00:00Z',
  configBefore:config(),configAfter:config(),genesisBefore:GENESIS.mainnet,genesisAfter:GENESIS.mainnet,
  firstFinalizedSlot:100,lastFinalizedSlot:104,addresses:[...keys],batch:{context:{slot:102},value:Array(6).fill(null)}});
const account=()=>({owner:system,lamports:12345,executable:false,data:['','base64'],space:0});
test('V2 exact PDA seed scheme, bumps and distinct identities',()=>{
  const program=new PublicKey(profile.proposedProgramId),mint=new PublicKey(profile.mint);
  const [farm,bump]=PublicKey.findProgramAddressSync([Buffer.from('farm-v2'),mint.toBuffer()],program);
  assert.deepEqual(targets.farm,{address:farm.toBase58(),bump});
  for(const [role,seed] of [['authority','authority-v2'],['principal','principal-v2'],['rewards','reward-v2']]){
    const [p,b]=PublicKey.findProgramAddressSync([Buffer.from(seed),farm.toBuffer()],program);
    assert.deepEqual(targets[role],{address:p.toBase58(),bump:b});
  }
  const [pd,pdb]=PublicKey.findProgramAddressSync([program.toBuffer()],new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'));
  assert.deepEqual(targets.programData,{address:pd.toBase58(),bump:pdb});
  assert.equal(new Set(keys).size,6);
});
test('reject reserved, off-curve and fee wallet program aliases',()=>{
  for(const proposedProgramId of [system,feeWallet,profile.mint,targets.farm.address,new PublicKey(Buffer.alloc(32,10)).toBase58()])
    assert.throws(()=>v2Targets({...profile,proposedProgramId},feeWallet));
});
test('absent accounts match only vacancy; every approval remains false',()=>{
  const r=verifyVacancy(fixture());assert.equal(r.vacancyPolicyMatched,true);
  for(const k of ['programKeyRoleVerified','programKeyPossessionVerified','productionExecutableVerified','independentReviewComplete',
    'mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'])assert.equal(r[k],false);
  assert.equal(r.productionStartUnixTimestamp,null);assert.equal(r.productionEndUnixTimestamp,null);
});
test('program and ProgramData must be absent even if system-prefunded',()=>{
  for(const i of [0,1]){const x=fixture();x.batch.value[i]=account();const r=verifyVacancy(x);
    assert.equal(r.vacancyPolicyMatched,false);assert.equal(r.blockers.length,1);}
});
test('empty canonical V2 PDAs may be prefunded; occupied layouts cannot pass',()=>{
  const x=fixture();for(let i=2;i<6;i++)x.batch.value[i]=account();
  assert.equal(verifyVacancy(x).vacancyPolicyMatched,true);
  for(const i of [2,3,4,5])for(const extra of [{executable:true},{owner:profile.mint},{data:['AQ==','base64'],space:1}]){
    const y=structuredClone(x);Object.assign(y.batch.value[i],extra);assert.equal(verifyVacancy(y).vacancyPolicyMatched,false);
  }
});
test('reject malformed accounts, wrong identities, stale slots and wrong genesis',()=>{
  for(const modify of [x=>x.batch.value.pop(),x=>x.addresses.reverse(),x=>x.lastFinalizedSlot=251,
    x=>x.batch.context.slot=99,x=>x.genesisAfter='other',x=>x.configAfter.chain.platformMint=system,
    x=>x.configAfter.chain.feeWallet=profile.proposedProgramId,
    x=>x.batch.value[2]={...account(),data:['!','base64']},x=>x.batch.value[2]={...account(),space:1},
    x=>x.batch.value[2]={...account(),lamports:0}]){const x=fixture();modify(x);assert.throws(()=>verifyVacancy(x));}
});
test('capture only explicit public GET and finalized read RPC methods',async()=>{
  const methods=[];let slotReads=0;
  const fetch=async(url,init)=>{
    assert.equal(init.redirect,'error');
    if(url===ORIGIN+'/api/config'){assert.equal(init.method,'GET');methods.push('config');return Response.json(config());}
    assert.equal(url,RPC);assert.equal(init.method,'POST');
    const q=JSON.parse(init.body);methods.push(q.method);
    let result;
    if(q.method==='getGenesisHash'){assert.deepEqual(q.params,[]);result=GENESIS.mainnet;}
    else if(q.method==='getSlot'){assert.deepEqual(q.params,[{commitment:'finalized'}]);result=slotReads++===0?100:104;}
    else{assert.equal(q.method,'getMultipleAccounts');assert.deepEqual(q.params,[keys,{encoding:'base64',commitment:'finalized',minContextSlot:100}]);
      result={context:{slot:102},value:Array(6).fill(null)};}
    return Response.json({jsonrpc:'2.0',id:q.id,result});
  };
  assert.equal(verifyVacancy(await captureVacancy(fetch)).vacancyPolicyMatched,true);
  assert.deepEqual(methods,['config','getGenesisHash','getSlot','getMultipleAccounts','getSlot','getGenesisHash','config']);
});
test('transport errors never become absence observations',async()=>{
  await assert.rejects(captureVacancy(async()=>new Response('rate limited',{status:429})),/429/);
  await assert.rejects(captureVacancy(async()=>{throw Error('offline');}),/transport/);
});
