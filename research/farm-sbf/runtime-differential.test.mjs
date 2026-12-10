// Bounded actual SBF differential/adversarial tests. Fixed local bootstrap,
// synthetic mint/ATA, no external RPC, user wallet or production authority.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,AuthorityType,
  createTransferCheckedInstruction,createCloseAccountInstruction,
  createAssociatedTokenAccountInstruction,createApproveInstruction,
  createRevokeInstruction,createSetAuthorityInstruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {depositor,keys,mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {initial,plan,encodeFarm,encodePosition} from '../farm-program/account-state.mjs';

const pk=s=>new PublicKey(s), token=TOKEN_PROGRAM_ID.toBase58(), system=SystemProgram.programId.toBase58();
const sha=b=>createHash('sha256').update(b).digest('hex');
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const position=id=>PublicKey.findProgramAddressSync([Buffer.from('position-v1'),pk(keys.farm).toBuffer(),le(id)],pk(keys.program))[0].toBase58();
const meta=(address,isWritable=false,isSigner=false)=>({pubkey:pk(address),isWritable,isSigner});
const roles={principal:keys.principal,rewards:keys.rewards,user:keys.userToken};
const protectedAddresses=[keys.depositor,keys.farm,keys.authority,keys.mint,keys.principal,keys.rewards,keys.userToken,position(0n),position(1n)];
const at=(bank,slot)=>{assert.ok(slot>=bank.slot(),'clock cannot move backwards');bank.nextSlot(slot-bank.slot());};
const tx=(...ix)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ix);
const raw=(bank,address)=>{const a=bank.acct(address);assert.ok(a,'missing '+address);return Buffer.from(a.data[0],'base64');};
const exactLeg=(actual,want)=>{
  assert.equal(actual.programId,want.programId.toBase58());
  assert.equal(actual.stackHeight,2);
  assert.deepEqual(actual.accounts,want.keys.map(k=>k.pubkey.toBase58()));
  assert.deepEqual(Buffer.from(bs58.decode(actual.data)),Buffer.from(want.data));
};
const serialized=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?String(v):v);
const actionBytes=x=>x.kind==='fund'?Buffer.concat([Buffer.from([0]),le(x.amount)]):
  x.kind==='deposit'?Buffer.concat([Buffer.from([1]),le(x.id),le(x.amount)]):
  Buffer.concat([Buffer.from([2]),le(x.id)]);
function instruction(x,creating=x.kind==='deposit'){
  const has=x.kind!=='fund';
  return new TransactionInstruction({programId:pk(keys.program),data:actionBytes(x),keys:[
    meta(keys.depositor,true,true),meta(keys.farm,true),meta(keys.authority),meta(keys.mint),
    meta(keys.principal,true),meta(keys.rewards,true),meta(keys.userToken,true),meta(token),
    ...(has?[meta(position(x.id),true)]:[]),...(creating?[meta(system)]:[])]});
}
const initialTerms={farmId:0n,startSlot:20n,endSlot:60n,rateNum:1n,rateDen:100n};

// Each case starts from the actual program initializer, never an injected
// Farm/vault/position. Only explicit malformed-account negative cases use
// controlled genesis-state mutation after a valid bootstrap.
async function fixture(artifact){
  const bank=startBank({slot:10});
  bank.svm.addProgramFromFile(keys.program,artifact);
  const fee=Keypair.fromSeed(Buffer.alloc(32,15));
  bank.fund(fee.publicKey,10);bank.fund(depositor.publicKey,10);
  const set=(address,owner,data,lamports=10000000n)=>bank.svm.setAccount({
    address,programAddress:owner,data,lamports,executable:false,space:BigInt(data.length)});
  set(keys.mint,token,mintData(1000n));set(keys.userToken,token,tokenData(keys.depositor,1000n));
  for(const a of [keys.farm,keys.principal,keys.rewards,keys.authority,position(0n),position(1n)])
    assert.equal(bank.acct(a),null);
  const rent=n=>bank.svm.minimumBalanceForRentExemption(BigInt(n));
  const authRent=rent(0);
  await bank.send(new Transaction().add(SystemProgram.transfer({fromPubkey:fee.publicKey,toPubkey:pk(keys.authority),lamports:Number(authRent)})),[fee]);
  const init=new TransactionInstruction({programId:pk(keys.program),data:Buffer.from([3]),keys:[
    meta(keys.depositor,true,true),meta(keys.farm,true),meta(keys.authority),meta(keys.mint),
    meta(keys.principal,true),meta(keys.rewards,true),meta(token),meta(system)]});
  const originalSol=BigInt(bank.acct(keys.depositor).lamports);
  bank.nextSlot();
  const sig=await bank.send(tx(init),[fee,depositor]),receipt=bank.history.get(sig);
  assert.ok(receipt&&receipt.units>0,'nonvacuous bootstrap');
  let f=initial(initialTerms),sol=originalSol-rent(88)-2n*rent(165);
  const positions=new Map(),balances={principal:0n,rewards:0n,user:1000n};
  let userRent=10000000n;
  let inactiveUserAuthorities=Buffer.alloc(64);
  const snapshot=()=>protectedAddresses.map(address=>({address,account:bank.acct(address)}));
  const stateHash=()=>sha(Buffer.from(serialized(snapshot())));
  const checkAccount=(address,owner,lamports,data)=>{
    const a=bank.acct(address);assert.ok(a,'missing '+address);
    assert.equal(a.owner,owner,'owner '+address);assert.equal(a.executable,false);
    assert.equal(BigInt(a.lamports),lamports,'lamports '+address);
    assert.equal(a.space,data.length);assert.deepEqual(raw(bank,address),data,'data '+address);
  };
  const check=()=>{
    checkAccount(keys.farm,keys.program,rent(88),encodeFarm(f));
    checkAccount(keys.authority,system,authRent,Buffer.alloc(0));
    checkAccount(keys.depositor,system,sol,Buffer.alloc(0));
    checkAccount(keys.mint,token,10000000n,mintData(1000n));
    for(const [role,address] of Object.entries(roles)){
      const owner=role==='user'?keys.depositor:keys.authority;
      const data=tokenData(owner,balances[role]);
      if(role==='user'){
        inactiveUserAuthorities.subarray(0,32).copy(data,76);
        inactiveUserAuthorities.subarray(32).copy(data,133);
      }
      checkAccount(address,token,role==='user'?userRent:rent(165),data);
    }
    for(const id of [0n,1n]){
      if(positions.has(id))checkAccount(position(id),keys.program,rent(81),encodePosition(positions.get(id)));
      else assert.equal(bank.acct(position(id)),null,'unexpected position allocation');
    }
    const open=[...positions.values()].filter(p=>!p.closed);
    assert.equal(open.reduce((s,p)=>s+p.principal,0n),f.principal);
    assert.equal(open.reduce((s,p)=>s+p.reserved,0n),f.reserved);
    assert.equal(balances.principal,f.principal);assert.equal(balances.rewards,f.free+f.reserved);
    assert.equal(balances.principal+balances.rewards+balances.user,1000n);
  };
  const predict=(x,signed=true)=>plan(f,{...x,slot:BigInt(bank.slot()),owner:depositor.publicKey.toBuffer(),signed},
    x.kind==='exit'?(positions.get(x.id)??null):null);
  const step=async(x)=>{
    const pre=stateHash(),want=predict(x),creating=x.kind==='deposit';
    const signature=await bank.send(tx(instruction(x)),[fee,depositor]),r=bank.history.get(signature);
    assert.ok(r&&r.units>0,'nonvacuous Farm execution');
    const index=r.top.findIndex(i=>i.programId===keys.program);
    assert.ok(index>=0);assert.equal(r.top.filter(i=>i.programId===keys.program).length,1);
    assert.equal(r.inner.length,1);assert.equal(r.inner[0].index,index);
    const legs=r.inner[0].instructions,expected=[];
    if(creating){
      assert.equal(positions.has(x.id),false);
      expected.push(SystemProgram.transfer({fromPubkey:depositor.publicKey,toPubkey:pk(position(x.id)),lamports:Number(rent(81))}),
        SystemProgram.allocate({accountPubkey:pk(position(x.id)),space:81}),
        SystemProgram.assign({accountPubkey:pk(position(x.id)),programId:pk(keys.program)}));
      sol-=rent(81);
    }
    for(const t of want.transfers){
      expected.push(createTransferCheckedInstruction(pk(roles[t.from]),pk(keys.mint),pk(roles[t.to]),
        pk(t.from==='user'?keys.depositor:keys.authority),t.amount,0,[],TOKEN_PROGRAM_ID));
      balances[t.from]-=t.amount;balances[t.to]+=t.amount;
    }
    assert.equal(legs.length,expected.length);
    expected.forEach((v,i)=>exactLeg(legs[i],v));
    f=want.farm;if(want.position)positions.set(want.position.id,want.position);
    check();
    return {action:x,slot:bank.slot(),computeUnits:r.units,cpiCount:legs.length,
      expectedTransfers:want.transfers,preStateSha256:pre,postStateSha256:stateHash(),
      farmSha256:sha(encodeFarm(f))};
  };
  const reject=(ix,signActor=true)=>{
    const before=snapshot(),pre=stateHash();
    const t=tx(ix);t.feePayer=fee.publicKey;t.recentBlockhash=bank.svm.latestBlockhash();
    if(signActor)t.sign(fee,depositor);else t.sign(fee);
    const response=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',
      params:[t.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(response.error?.code,-32002,'must reject at actual runtime');
    const logs=response.error.data.logs;
    assert.ok(Array.isArray(logs));
    assert.equal(logs.filter(l=>l===`Program ${keys.program} invoke [1]`).length,1,'must reach Farm');
    const failures=logs.filter(l=>l.startsWith(`Program ${keys.program} failed:`));
    assert.equal(failures.length,1);
    assert.match(failures[0],/invalid program argument|invalid argument/i,'must reject through Farm argument gate, not compute exhaustion');
    assert.equal(logs.filter(l=>l===`Program ${keys.program} success`).length,0);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${token} invoke`)||l.startsWith(`Program ${system} invoke`)).length,0,'preflight rejection must precede all CPIs');
    assert.deepEqual(snapshot(),before,'protected account bytes and metadata changed on rejection');
    assert.equal(stateHash(),pre);
    return {slot:bank.slot(),failure:failures[0],preStateSha256:pre,postStateSha256:stateHash()};
  };
  // Mutate only synthetic prestate. Restore exactly after the test; no
  // claim that these malformed states are reachable through valid Farm CPI.
  const corrupt=(address,change,rentTopUp=false)=>{
    const prior=bank.acct(address);assert.ok(prior);
    const bytes=raw(bank,address),result=change(Buffer.from(bytes))??bytes;
    // The mutator receives a distinct buffer and must return its bytes.
    // For oversized snapshots, deliberately supply enough synthetic
    // lamports so a rent check cannot mask the shape rejection.
    const lamports=BigInt(prior.lamports);
    const funded=rentTopUp&&rent(result.length)>lamports?rent(result.length):lamports;
    set(address,prior.owner,result,funded);
    return ()=>set(address,prior.owner,bytes,BigInt(prior.lamports));
  };
  // Real user-account recovery instructions, never synthetic state
  // writes. The fee payer is distinct from the position owner and
  // receives any ATA close refund; exclude only that payer from the
  // protected state. All other accounts must remain byte-identical.
  const externalAta=async(ix,signActor=true)=>{
    assert.ok([token,ASSOCIATED_TOKEN_PROGRAM_ID.toBase58()].includes(ix.programId.toBase58()));
    const other=()=>snapshot().filter(x=>x.address!==keys.userToken);
    const before=other(),pre=stateHash();
    const sig=await bank.send(tx(ix),signActor?[fee,depositor]:[fee]);
    const r=bank.history.get(sig);assert.ok(r&&r.units>0);
    assert.ok(r.logs.some(x=>x===`Program ${ix.programId.toBase58()} success`));
    assert.deepEqual(other(),before,'ATA recovery modified protected non-ATA account');
    return {program:ix.programId.toBase58(),instructionHex:Buffer.from(ix.data).toString('hex'),
      computeUnits:r.units,preStateSha256:pre,postStateSha256:stateHash()};
  };
  const requireCleanAta=()=>{
    const a=bank.acct(keys.userToken);assert.ok(a,'canonical ATA missing');
    assert.equal(a.owner,token);assert.equal(a.executable,false);assert.equal(a.space,165);
    const lamports=BigInt(a.lamports);assert.ok(lamports>=rent(165),'restored ATA is not rent exempt');
    const actual=raw(bank,keys.userToken),expected=tokenData(keys.depositor,balances.user);
    // Some legacy SPL implementations retain inactive COption payloads.
    // Only the two inactive key payloads may be inherited; the None
    // tags, zero delegation, owner, mint, state and amount stay exact.
    actual.subarray(76,108).copy(expected,76);
    actual.subarray(133,165).copy(expected,133);
    assert.deepEqual(actual,expected);
    inactiveUserAuthorities=Buffer.concat([actual.subarray(76,108),actual.subarray(133,165)]);
    userRent=lamports;check();
    return String(lamports);
  };
  const rejectCompute=(x,units)=>{
    const prior=snapshot(),pre=stateHash();
    const t=new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units}),instruction(x));
    t.feePayer=fee.publicKey;t.recentBlockhash=bank.svm.latestBlockhash();t.sign(fee,depositor);
    const response=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',
      params:[t.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(response.error?.code,-32002);
    const logs=response.error.data.logs;
    assert.ok(Array.isArray(logs));
    assert.equal(logs.filter(l=>l===`Program ${keys.program} invoke [1]`).length,1);
    const failures=logs.filter(l=>l.startsWith(`Program ${keys.program} failed:`));
    assert.equal(failures.length,1);
    assert.match(failures[0],/compute|computational|CUs|budget/i,'must actually exhaust compute in Farm');
    assert.deepEqual(snapshot(),prior,'compute failure must roll back protected state');
    assert.equal(stateHash(),pre);check();
    return {units,failure:failures[0],preStateSha256:pre,postStateSha256:stateHash(),
      successfulTokenInvocations:logs.filter(l=>l===`Program ${token} success`).length};
  };
  check();
  return {bank,fee,step,reject,predict,check,corrupt,externalAta,requireCleanAta,rejectCompute,
    farm:()=>f,balances:()=>({...balances})};
}

const positive=[
  ['zero-cap-immediate',1n,20,20],
  ['zero-cap-mature',2n,20,60],
  ['first-rounded-reward',3n,20,59],
  ['last-slot-rounded-zero',99n,59,60],
  ['last-slot-immediate',100n,59,59],
  ['last-slot-mature',100n,59,60],
  ['fractional-one-slot',101n,21,22],
  ['fractional-multi-slot',137n,22,25],
  ['full-cap-immediate',250n,20,20],
  ['fractional-early',250n,20,21],
  ['exact-maturity',250n,20,60],
  ['after-maturity-capped',250n,20,80]
];
const deposit={kind:'deposit',id:0n,amount:10n};
const fund=amount=>({kind:'fund',amount});
const mutate=(offset,value)=>b=>{b[offset]=value;return b;};
const oversized=b=>{assert.ok(b.length<65536);const x=Buffer.alloc(65536);b.copy(x);return x;};
const setKey=(offset,key)=>b=>{pk(key).toBuffer().copy(b,offset);return b;};
const replaceMeta=(i,address,writable=false,signer=false)=>ix=>{ix.keys[i]=meta(address,writable,signer);return ix;};
// The local state is otherwise valid and each case independently bootstraps
// and funds before rejection. All ordinary deposit mutations keep a valid
// economic action; the model-rejected cases are explicitly distinguished.
const negative=[
  {name:'insufficient-reward-capacity',action:{...deposit,amount:200n},modelReject:true},
  {name:'zero-funding',action:fund(0n),modelReject:true},
  {name:'zero-deposit',action:{...deposit,amount:0n},modelReject:true},
  {name:'wrong-next-nonce',action:{...deposit,id:1n},modelReject:true},
  {name:'insufficient-user-token-balance',action:fund(951n)},
  {name:'missing-actor-signature',signed:false,modify:replaceMeta(0,keys.depositor,true,false),modelReject:true},
  {name:'readonly-farm',modify:replaceMeta(1,keys.farm,false,false)},
  {name:'substituted-authority',modify:replaceMeta(2,keys.mint,false,false)},
  {name:'aliased-vaults',modify:replaceMeta(5,keys.principal,true,false)},
  {name:'wrong-token-program',action:fund(1n),modify:replaceMeta(7,system)},
  {name:'wrong-system-program',modify:replaceMeta(9,token)},
  {name:'mint-authority-present',account:keys.mint,change:mutate(0,1)},
  {name:'mint-freeze-authority-present',account:keys.mint,change:mutate(46,1)},
  {name:'unexpected-mint-decimals',account:keys.mint,change:mutate(44,1)},
  {name:'frozen-principal-vault',account:keys.principal,change:mutate(108,2)},
  {name:'reward-delegate-present',account:keys.rewards,change:mutate(72,1)},
  {name:'reward-close-authority-present',account:keys.rewards,change:mutate(129,1)},
  {name:'wrong-vault-token-authority',account:keys.rewards,change:setKey(32,keys.depositor)},
  {name:'unsupported-vault-extension',account:keys.rewards,change:b=>Buffer.concat([b,Buffer.from([1])])},
  {name:'reward-vault-deficit',account:keys.rewards,change:b=>{b.writeBigUInt64LE(49n,64);return b;}},
  {name:'user-delegate-present',account:keys.userToken,change:mutate(72,1)},
  {name:'deposit-at-end-slot',slot:60,modelReject:true},
  // Ordinary fund uses the 8-account path (no creation). All oversized
  // inputs are separately rent-funded, valid-key synthetic prestates.
  ...[['actor',keys.depositor],['farm',keys.farm],['authority',keys.authority],
      ['mint',keys.mint],['principal',keys.principal],['reward',keys.rewards],
      ['user',keys.userToken]].map(([role,account])=>({
        name:'oversized-'+role+'-fund',account,change:oversized,action:fund(1n),rentTopUp:true})),
  {name:'oversized-position-exit',account:position(0n),change:oversized,rentTopUp:true,
    seedDeposit:true,action:{kind:'exit',id:0n}}
];

test('actual SBF differential: fixed-term reward rounding and adversarial admission matrix',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const reportPath=process.env.THUS_FARM_RUNTIME_DIFFERENTIAL_REPORT;
  assert.ok(artifact&&reportPath&&/^[0-9a-f]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(sha(elf),digest);assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const reports=[];
  assert.equal(positive.length,12);assert.equal(negative.length,30);
  for(const [name,amount,opened,exited] of positive){
    const c=await fixture(artifact),trace=[];
    // Independent integer oracle for this fixed 1/100 schedule; do not
    // derive expectations only from the same planner used by the codec.
    const cap=amount*BigInt(60-opened)/100n;
    const earned=amount*BigInt(Math.min(exited,60)-opened)/100n;
    at(c.bank,20);
    if(cap>0n)trace.push(await c.step(fund(cap)));
    at(c.bank,opened);trace.push(await c.step({...deposit,amount}));
    assert.equal(c.farm().free,0n);assert.equal(c.farm().reserved,cap);
    assert.equal(c.farm().principal,amount);
    at(c.bank,exited);const e=await c.step({kind:'exit',id:0n});trace.push(e);
    assert.equal(e.expectedTransfers.length,earned===0n?1:2);
    assert.equal(e.expectedTransfers[0].amount,amount);
    if(earned>0n)assert.equal(e.expectedTransfers[1].amount,earned);
    assert.equal(c.farm().principal,0n);assert.equal(c.farm().reserved,0n);
    assert.equal(c.farm().free,cap-earned);
    assert.deepEqual(c.balances(),{principal:0n,rewards:cap-earned,user:1000n-cap+earned});
    reports.push({name,kind:'economic',amount,opened,exited,cap,earned,trace});
    console.log('SBF differential accepted:',name,'cap',String(cap),'earned',String(earned));
  }
  for(const n of negative){
    const c=await fixture(artifact);
    at(c.bank,20);await c.step(fund(50n));
    if(n.seedDeposit){at(c.bank,21);await c.step(deposit);}
    at(c.bank,n.slot??(n.seedDeposit?22:21));
    const action=n.action??deposit;
    if(n.modelReject)assert.throws(()=>c.predict(action,n.signed??true),'model must reject '+n.name);
    else assert.doesNotThrow(()=>c.predict(action),'account-only case must be economically valid '+n.name);
    const restore=n.account?c.corrupt(n.account,n.change,n.rentTopUp===true):()=>{};
    const ix=instruction(action);
    if(n.modify)n.modify(ix);
    const evidence=c.reject(ix,n.signed??true);
    restore();c.check();
    reports.push({name:n.name,kind:'rejection',action,modelRejected:Boolean(n.modelReject),
      syntheticMalformedPrestate:Boolean(n.account),oversizedRentFunded:n.rentTopUp===true,...evidence});
    console.log('SBF differential rejected:',n.name);
  }
  const names=new Set(reports.map(r=>r.name));assert.equal(names.size,42);
  assert.equal(reports.filter(r=>r.kind==='economic').length,12);
  assert.equal(reports.filter(r=>r.kind==='rejection').length,30);
  const result={schema:1,scope:'unsigned bounded local SBF runtime matrix; not universal refinement or mainnet execution',
    elfSha256:digest,elfBytes:elf.length,plannerSha256:sha(readFileSync(new URL('../farm-program/account-state.mjs',import.meta.url))),
    suiteSha256:sha(readFileSync(new URL(import.meta.url))),economicCases:12,rejectionCases:30,
    acceptedEconomicTransitions:reports.filter(r=>r.kind==='economic').reduce((n,r)=>n+r.trace.length,0),
    allProtectedRejectionsUnchanged:true,allRejectionsBeforeCpi:true,cases:reports};
  writeFileSync(reportPath,JSON.stringify(JSON.parse(serialized(result)),null,2)+'\n');
  console.log('Farm actual SBF differential matrix:',result.economicCases,'economic cases,',result.rejectionCases,'rejection cases,',result.acceptedEconomicTransitions,'accepted economic transitions.');
});


/** Recovery is real local SPL/ATA execution, not genesis injection.
 * These witnesses are conditional progress, not a proof of all exit
 * circumstances. No change to Farm source or account admission. */
test('actual SBF withdrawal liveness: restore canonical ATA and retry failed exits',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const reportPath=process.env.THUS_FARM_RUNTIME_LIVENESS_REPORT;
  assert.ok(artifact&&reportPath&&/^[0-9a-f]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);
  assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(sha(elf),digest);assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const reports=[],exit={kind:'exit',id:0n};
  const finish=async(c,amount,slot,earned,cap)=>{
    at(c.bank,slot);
    const e=await c.step(exit);
    assert.deepEqual(e.expectedTransfers,[{from:'principal',to:'user',amount},
      ...(earned>0n?[{from:'rewards',to:'user',amount:earned}]:[])]);
    assert.equal(c.farm().principal,0n);assert.equal(c.farm().reserved,0n);
    assert.equal(c.farm().free,cap-earned+(amount===700n?20n:60n));
    assert.equal(c.balances().principal,0n);
    assert.equal(c.balances().user,1000n-(amount===700n?300n:100n)+earned);
    return e;
  };
  const setup=async(amount,budget)=>{
    const c=await fixture(artifact);
    at(c.bank,20);
    const funding=await c.step(fund(budget));
    const opened=await c.step({...deposit,amount});
    assert.equal(c.farm().principal,amount);
    assert.equal(c.farm().reserved,amount*40n/100n);
    return {c,funding,opened};
  };
  {
    const {c,funding,opened}=await setup(700n,300n);
    assert.equal(c.balances().user,0n,'ATA must really be empty before closing');
    at(c.bank,21);
    const close=await c.externalAta(createCloseAccountInstruction(pk(keys.userToken),c.fee.publicKey,depositor.publicKey,[],TOKEN_PROGRAM_ID));
    const missing=c.bank.acct(keys.userToken);
    // A runtime may expose a closed account as an absent account or a
    // zero-lamport empty system account; neither is an initialized ATA.
    assert.ok(missing===null||(missing.lamports===0&&missing.owner===system&&missing.space===0),
      'actual SPL close did not remove the ATA');
    at(c.bank,22);
    assert.doesNotThrow(()=>c.predict(exit),'model withdrawal is eligible');
    const blocked=c.reject(instruction(exit));
    assert.equal(c.farm().principal,700n);assert.equal(c.farm().reserved,280n);
    at(c.bank,23);
    const restored=await c.externalAta(createAssociatedTokenAccountInstruction(c.fee.publicKey,pk(keys.userToken),
      depositor.publicKey,pk(keys.mint),TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID),false);
    const rent=c.requireCleanAta();
    const paid=await finish(c,700n,60,280n,280n);
    reports.push({name:'closed-ata-recreated',funding,opened,blocked,repairs:[close,restored],restoredRentLamports:rent,paid,
      principalRaw:'700',earnedRaw:'280'});
    console.log('Farm liveness: actual ATA close/recreation and mature withdrawal passed');
  }
  {
    const {c,funding,opened}=await setup(100n,100n);
    at(c.bank,21);
    const approve=await c.externalAta(createApproveInstruction(pk(keys.userToken),c.fee.publicKey,depositor.publicKey,1n,[],TOKEN_PROGRAM_ID));
    const delegated=raw(c.bank,keys.userToken);
    assert.equal(delegated.readUInt32LE(72),1);
    assert.deepEqual(delegated.subarray(76,108),c.fee.publicKey.toBuffer());
    assert.equal(delegated.readBigUInt64LE(121),1n);
    at(c.bank,22);
    assert.doesNotThrow(()=>c.predict(exit));
    const blocked=c.reject(instruction(exit));
    at(c.bank,23);
    const revoke=await c.externalAta(createRevokeInstruction(pk(keys.userToken),depositor.publicKey,[],TOKEN_PROGRAM_ID));
    // Legacy SPL COption may retain inactive key payload bytes after
    // Revoke. Farm only admits None tag and zero delegated amount and
    // preserves all other token bytes through CPI. Verify exact observed
    // post-repair layout separately below rather than assume zero payload.
    const restoredRentLamports=c.requireCleanAta();
    const paid=await finish(c,100n,25,5n,40n);
    reports.push({name:'delegate-revoked',funding,opened,blocked,repairs:[approve,revoke],restoredRentLamports,paid,
      principalRaw:'100',earnedRaw:'5'});
    console.log('Farm liveness: actual SPL approve/revoke and early withdrawal passed');
  }
  {
    const {c,funding,opened}=await setup(100n,100n);
    at(c.bank,21);
    const change=await c.externalAta(createSetAuthorityInstruction(pk(keys.userToken),depositor.publicKey,
      AuthorityType.CloseAccount,c.fee.publicKey,[],TOKEN_PROGRAM_ID));
    const configured=raw(c.bank,keys.userToken);
    assert.equal(configured.readUInt32LE(129),1);
    assert.deepEqual(configured.subarray(133,165),c.fee.publicKey.toBuffer());
    at(c.bank,22);
    assert.doesNotThrow(()=>c.predict(exit));
    const blocked=c.reject(instruction(exit));
    at(c.bank,23);
    const reset=await c.externalAta(createSetAuthorityInstruction(pk(keys.userToken),c.fee.publicKey,
      AuthorityType.CloseAccount,null,[],TOKEN_PROGRAM_ID),false);
    const restoredRentLamports=c.requireCleanAta();
    const paid=await finish(c,100n,63,40n,40n);
    reports.push({name:'close-authority-removed',funding,opened,blocked,repairs:[change,reset],restoredRentLamports,paid,
      principalRaw:'100',earnedRaw:'40'});
    console.log('Farm liveness: actual close-authority removal and late withdrawal passed');
  }
  {
    const {c,funding,opened}=await setup(100n,100n);
    at(c.bank,60);
    assert.doesNotThrow(()=>c.predict(exit));
    const blocked=c.rejectCompute(exit,10000);
    // Different blockhash avoids replaying the rejected transaction.
    const paid=await finish(c,100n,61,40n,40n);
    assert.ok(paid.computeUnits>blocked.units);
    reports.push({name:'compute-budget-retry',funding,opened,blocked,repairs:[],paid,principalRaw:'100',earnedRaw:'40'});
    console.log('Farm liveness: actual low-compute failure rollback and successful retry passed');
  }
  assert.equal(new Set(reports.map(x=>x.name)).size,4);
  for(const r of reports)assert.equal(r.blocked.preStateSha256,r.blocked.postStateSha256);
  const result={schema:1,scope:'unsigned bounded withdrawal recovery witnesses in pinned local LiteSVM; no universal progress claim',
    elfSha256:digest,elfBytes:elf.length,suiteSha256:sha(readFileSync(new URL(import.meta.url))),
    cases:reports,successfulRecoveries:4,allRejectedStatesUnchanged:true};
  writeFileSync(reportPath,JSON.stringify(JSON.parse(serialized(result)),null,2)+'\n');
  console.log('Farm actual SBF withdrawal recovery matrix:',result.successfulRecoveries,'cases.');
});
