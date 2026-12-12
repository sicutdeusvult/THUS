// First bounded real-SBF fixture. Run ONLY with a reviewed local build;
// no network RPC or user keys. An absent binary is a hard failure, not skip.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,getAssociatedTokenAddressSync,createTransferCheckedInstruction,createInitializeAccount3Instruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {depositor,keys,snapshot,mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {initial,plan,encodeFarm,encodePosition,decodeFarm,decodePosition} from '../farm-program/account-state.mjs';

const pk = s => new PublicKey(s);
const le = n => {const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
test('local Farm SBF: funding, deposit, early PDA exit, wrong PDA and replay rejection', {timeout:120000}, async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE, digest=process.env.THUS_FARM_SBF_SHA256;
  assert.ok(artifact && /^[0-9a-f]{64}$/.test(digest||''),'reviewed binary path and SHA-256 required');
  const bytes=readFileSync(artifact);
  assert.equal(bytes.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10});
  bank.svm.addProgramFromFile(keys.program,artifact);
  bank.fund(depositor.publicKey,10);
  let f=initial({farmId:0n,startSlot:10n,endSlot:30n,rateNum:1n,rateDen:100n});
  let p=null;
  const [pos]=PublicKey.findProgramAddressSync([Buffer.from('position-v1'),pk(keys.farm).toBuffer(),le(0n)],pk(keys.program));
  const owner=depositor.publicKey.toBuffer();
  const set=(address,programAddress,data,lamports=10000000n)=>bank.svm.setAccount({
    address,programAddress,data,lamports,executable:false,space:BigInt(data.length)});
  for(const a of Object.values(snapshot().accounts))set(a.address,a.owner,a.data);
  set(keys.farm,keys.program,encodeFarm(f));
  set(pos.toBase58(),keys.program,Buffer.alloc(81));
  set(keys.authority,'11111111111111111111111111111111',Buffer.alloc(0));
  const balances={principal:0n,rewards:0n,user:1000n};
  const get=address=>{const a=bank.acct(address);assert.ok(a,'missing '+address);return Buffer.from(a.data[0],'base64');};
  const tokenKeys={principal:keys.principal,rewards:keys.rewards,user:keys.userToken};
  const accounts=(position,authority=keys.authority)=>[
    {pubkey:pk(keys.depositor),isSigner:true,isWritable:true},
    {pubkey:pk(keys.farm),isSigner:false,isWritable:true},
    {pubkey:pk(authority),isSigner:false,isWritable:false},
    {pubkey:pk(keys.mint),isSigner:false,isWritable:false},
    {pubkey:pk(keys.principal),isSigner:false,isWritable:true},
    {pubkey:pk(keys.rewards),isSigner:false,isWritable:true},
    {pubkey:pk(keys.userToken),isSigner:false,isWritable:true},
    {pubkey:TOKEN_PROGRAM_ID,isSigner:false,isWritable:false},
    ...(position?[{pubkey:pos,isSigner:false,isWritable:true}]:[])];
  const send=(data,position,authority)=>bank.send(new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({units:400000}),
    new TransactionInstruction({programId:pk(keys.program),keys:accounts(position,authority),data})),[depositor]);
  const check=()=>{
    assert.deepEqual(decodeFarm(get(keys.farm)),f);
    if(p)assert.deepEqual(decodePosition(get(pos.toBase58())),p);
    else assert.deepEqual(get(pos.toBase58()),Buffer.alloc(81));
    for(const [role,address] of Object.entries(tokenKeys))assert.equal(get(address).readBigUInt64LE(64),balances[role]);
  };
  const tracked=()=>[keys.farm,pos.toBase58(),...Object.values(tokenKeys),keys.mint].map(get);
  const apply=async(action,data,position)=>{
    bank.nextSlot();
    const expected=plan(f,{...action,slot:BigInt(bank.slot()),owner,signed:true},action.kind==='exit'?p:null);
    const sig=await send(data,position);
    const receipt=bank.history.get(sig);assert.ok(receipt,'missing local receipt');
    // The local bank stores inner instructions grouped by top-level
    // instruction index, not as a flat array. Bind CPI to the actual Farm ix.
    const farmIndex=receipt.top.findIndex(ix=>ix.programId===keys.program);
    assert.ok(farmIndex>=0,'missing top-level Farm instruction');
    assert.equal(receipt.top.filter(ix=>ix.programId===keys.program).length,1);
    const groups=receipt.inner.filter(group=>group.index===farmIndex);
    assert.equal(groups.length,1,'missing or duplicate Farm CPI group');
    assert.equal(receipt.inner.length,1,'unexpected CPI outside Farm instruction');
    const legs=groups[0].instructions;
    assert.equal(legs.length,expected.transfers.length,'actual token CPI leg count differs');
    for(let i=0;i<legs.length;i++){
      const leg=legs[i],t=expected.transfers[i];
      assert.equal(leg.programId,TOKEN_PROGRAM_ID.toBase58(),'unexpected CPI target');
      assert.equal(leg.stackHeight,2,'unexpected CPI stack height');
      assert.deepEqual(leg.accounts,[tokenKeys[t.from],keys.mint,tokenKeys[t.to],
        t.from==='user'?keys.depositor:keys.authority],'CPI account roles differ');
      assert.deepEqual(Buffer.from(bs58.decode(leg.data)),
        Buffer.concat([Buffer.from([12]),le(t.amount),Buffer.from([0])]),'TransferChecked bytes differ');
    }
    assert.ok(receipt.units>0,'non-vacuous compute usage required');
    for(const t of expected.transfers){balances[t.from]-=t.amount;balances[t.to]+=t.amount;}
    f=expected.farm;if(expected.position)p=expected.position;
    check();console.log(action.kind,'local SBF compute units:',receipt.units);
  };
  check();
  await apply({kind:'fund',amount:100n},Buffer.concat([Buffer.from([0]),le(100n)]),false);
  await apply({kind:'deposit',id:0n,amount:100n},Buffer.concat([Buffer.from([1]),le(0n),le(100n)]),true);
  bank.nextSlot(3);
  const beforeWrong=tracked();
  const badAuthority=keys.depositor;
  await assert.rejects(send(Buffer.concat([Buffer.from([2]),le(0n)]),true,badAuthority));
  assert.deepEqual(tracked(),beforeWrong);
  await apply({kind:'exit',id:0n},Buffer.concat([Buffer.from([2]),le(0n)]),true);
  assert.equal(f.principal,0n);assert.equal(p.closed,true);
  bank.nextSlot();
  const beforeReplay=tracked();
  await assert.rejects(send(Buffer.concat([Buffer.from([2]),le(0n)]),true));
  assert.deepEqual(tracked(),beforeReplay);
  console.log('Local fixture: actual Farm token CPIs and early exit matched; wrong authority and replay rejected.');
});

/** Second genesis-only fixture, using identical compiled Farm code and
 * the independently differentially tested planner. No external RPC. */
test('local Farm SBF: multi-owner reservations, zero-free mature exit, donation and transaction rollback', {timeout:120000}, async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE, digest=process.env.THUS_FARM_SBF_SHA256;
  assert.ok(artifact && /^[0-9a-f]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);
  assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(createHash('sha256').update(elf).digest('hex'),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10});
  bank.svm.addProgramFromFile(keys.program,artifact);
  const a=depositor,b=Keypair.fromSeed(Buffer.alloc(32,12));
  for(const owner of [a,b])bank.fund(owner.publicKey,10);
  const actor=k=>k.publicKey.toBase58();
  const ata=k=>getAssociatedTokenAddressSync(pk(keys.mint),k.publicKey,false,TOKEN_PROGRAM_ID).toBase58();
  assert.equal(ata(a),keys.userToken);
  assert.notEqual(ata(a),ata(b));
  const position=id=>PublicKey.findProgramAddressSync([Buffer.from('position-v1'),pk(keys.farm).toBuffer(),le(id)],pk(keys.program))[0].toBase58();
  const addresses=[keys.farm,keys.mint,keys.principal,keys.rewards,keys.authority,ata(a),ata(b),position(0n),position(1n),position(2n)];
  assert.equal(new Set(addresses).size,addresses.length);
  const set=(address,programAddress,data)=>bank.svm.setAccount({address,programAddress,data,lamports:10000000n,executable:false,space:BigInt(data.length)});
  const token=TOKEN_PROGRAM_ID.toBase58();
  let f=initial({farmId:0n,startSlot:10n,endSlot:30n,rateNum:1n,rateDen:100n});
  const positions=new Map();
  const balances=new Map([[keys.principal,0n],[keys.rewards,0n],[ata(a),600n],[ata(b),400n]]);
  const owners=new Map([[keys.principal,keys.authority],[keys.rewards,keys.authority],[ata(a),actor(a)],[ata(b),actor(b)]]);
  const accountBytes=new Map();
  const seed=(address,owner,data)=>{set(address,owner,data);accountBytes.set(address,{owner,data:Buffer.from(data)});};
  seed(keys.farm,keys.program,encodeFarm(f));
  seed(keys.mint,token,mintData(1000n));
  seed(keys.authority,'11111111111111111111111111111111',Buffer.alloc(0));
  for(const [address,amount] of balances)seed(address,token,tokenData(owners.get(address),amount));
  for(const id of [0n,1n,2n])seed(position(id),keys.program,Buffer.alloc(81));
  const snapshotAll=()=>addresses.map(address=>{const value=bank.acct(address);assert.ok(value,'missing '+address);return value;});
  let rewardSurplus=0n;
  const check=()=>{
    accountBytes.get(keys.farm).data=encodeFarm(f);
    for(const id of [0n,1n,2n])accountBytes.get(position(id)).data=positions.has(id)?encodePosition(positions.get(id)):Buffer.alloc(81);
    for(const [address,amount] of balances)accountBytes.get(address).data=tokenData(owners.get(address),amount);
    for(const address of addresses){
      const actual=bank.acct(address),expected=accountBytes.get(address);
      assert.ok(actual,'missing '+address);
      assert.equal(actual.owner,expected.owner,'owner '+address);
      assert.equal(actual.lamports,10000000,'lamports '+address);
      assert.equal(actual.executable,false,'executable '+address);
      assert.equal(actual.space,expected.data.length,'space '+address);
      assert.deepEqual(Buffer.from(actual.data[0],'base64'),expected.data,'complete account bytes '+address);
    }
    assert.equal(balances.get(keys.principal),f.principal);
    assert.equal(balances.get(keys.rewards),f.free+f.reserved+rewardSurplus);
    assert.equal([...balances.values()].reduce((s,n)=>s+n,0n),1000n);
    const open=[...positions.values()].filter(p=>!p.closed);
    assert.equal(open.reduce((s,p)=>s+p.principal,0n),f.principal);
    assert.equal(open.reduce((s,p)=>s+p.reserved,0n),f.reserved);
  };
  const roles=k=>({principal:keys.principal,rewards:keys.rewards,user:ata(k)});
  const metas=(k,id)=>[
    {pubkey:k.publicKey,isSigner:true,isWritable:true},
    {pubkey:pk(keys.farm),isSigner:false,isWritable:true},
    {pubkey:pk(keys.authority),isSigner:false,isWritable:false},
    {pubkey:pk(keys.mint),isSigner:false,isWritable:false},
    {pubkey:pk(keys.principal),isSigner:false,isWritable:true},
    {pubkey:pk(keys.rewards),isSigner:false,isWritable:true},
    {pubkey:pk(ata(k)),isSigner:false,isWritable:true},
    {pubkey:TOKEN_PROGRAM_ID,isSigner:false,isWritable:false},
    ...(id===undefined?[]:[{pubkey:pk(position(id)),isSigner:false,isWritable:true}])];
  const bytesFor=x=>x.kind==='fund'?Buffer.concat([Buffer.from([0]),le(x.amount)]):
    x.kind==='deposit'?Buffer.concat([Buffer.from([1]),le(x.id),le(x.amount)]):
    Buffer.concat([Buffer.from([2]),le(x.id)]);
  const ix=(k,x)=>new TransactionInstruction({programId:pk(keys.program),keys:metas(k,x.id),data:bytesFor(x)});
  const tx=(...instructions)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...instructions);
  const modeled=(k,x)=>plan(f,{...x,slot:BigInt(bank.slot()),owner:k.publicKey.toBuffer(),signed:true},
    x.kind==='exit'?positions.get(x.id):null);
  const apply=async(k,x)=>{
    bank.nextSlot();
    const predicted=modeled(k,x);
    const sig=await bank.send(tx(ix(k,x)),[k]);
    const receipt=bank.history.get(sig);
    assert.ok(receipt&&receipt.units>0);
    const index=receipt.top.findIndex(v=>v.programId===keys.program);
    assert.ok(index>=0);
    assert.equal(receipt.inner.length,1);
    assert.equal(receipt.inner[0].index,index);
    const legs=receipt.inner[0].instructions,r=roles(k);
    assert.equal(legs.length,predicted.transfers.length);
    for(const [i,t] of predicted.transfers.entries()){
      const leg=legs[i];
      assert.equal(leg.programId,token);assert.equal(leg.stackHeight,2);
      assert.deepEqual(leg.accounts,[r[t.from],keys.mint,r[t.to],t.from==='user'?actor(k):keys.authority]);
      assert.deepEqual(Buffer.from(bs58.decode(leg.data)),Buffer.concat([Buffer.from([12]),le(t.amount),Buffer.from([0])]));
      balances.set(r[t.from],balances.get(r[t.from])-t.amount);
      balances.set(r[t.to],balances.get(r[t.to])+t.amount);
    }
    f=predicted.farm;if(predicted.position)positions.set(predicted.position.id,predicted.position);
    check();console.log('multi-owner',x.kind,'slot',bank.slot(),'CU',receipt.units);
  };
  // Actual failure logs from the local RPC adapter. Transaction fees are
  // excluded: compare every protected account, not the payer's SOL balance.
  const reject=(k,instructions,requiresFirstSuccess=false)=>{
    const prior=snapshotAll();
    const transaction=tx(...instructions);
    transaction.feePayer=k.publicKey;
    transaction.recentBlockhash=bank.svm.latestBlockhash();
    transaction.sign(k);
    const response=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',
      params:[transaction.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.ok(response.error,'expected actual local runtime rejection');
    assert.equal(response.error.code,-32002);
    const logs=response.error.data.logs;
    assert.ok(Array.isArray(logs),'missing failure logs');
    const invoked=logs.filter(l=>l===`Program ${keys.program} invoke [1]`);
    assert.equal(invoked.length,requiresFirstSuccess?2:1,'expected Farm invocation count');
    const failures=logs.filter(l=>l.startsWith(`Program ${keys.program} failed:`));
    assert.equal(failures.length,1,'expected Farm rejection');
    if(requiresFirstSuccess){
      const success=logs.indexOf(`Program ${keys.program} success`);
      const failure=logs.indexOf(failures[0]);
      assert.ok(success>=0&&success<failure,'first Farm instruction must have succeeded before second failed');
      assert.equal(logs.filter(l=>l===`Program ${token} success`).length,2,'first Farm exit must have executed both token CPIs');
    }else{
      assert.equal(logs.filter(l=>l===`Program ${token} success`).length,0,'unexpected successful token CPI');
    }
    assert.deepEqual(snapshotAll(),prior,'protected account state must roll back exactly');
    check();
  };
  check();
  await apply(a,{kind:'fund',amount:52n});                 // slot 11
  await apply(a,{kind:'deposit',id:0n,amount:100n});       // slot 12: reserve 18
  await apply(b,{kind:'deposit',id:1n,amount:200n});       // slot 13: reserve 34
  assert.equal(f.free,0n);assert.equal(f.reserved,52n);
  bank.nextSlot();
  assert.throws(()=>modeled(b,{kind:'exit',id:0n}));
  reject(b,[ix(b,{kind:'exit',id:0n})]);
  bank.nextSlot();
  const donation=7n;
  const beforeFarm=Buffer.from(bank.acct(keys.farm).data[0],'base64');
  await bank.send(new Transaction().add(createTransferCheckedInstruction(pk(ata(a)),pk(keys.mint),pk(keys.rewards),a.publicKey,donation,0)),[a]);
  balances.set(ata(a),balances.get(ata(a))-donation);
  balances.set(keys.rewards,balances.get(keys.rewards)+donation);
  rewardSurplus+=donation;
  assert.deepEqual(Buffer.from(bank.acct(keys.farm).data[0],'base64'),beforeFarm);
  check();
  bank.nextSlot();
  const insufficient={kind:'deposit',id:2n,amount:10n};
  assert.throws(()=>modeled(a,insufficient),/insufficient rewards/);
  reject(a,[ix(a,insufficient)]);  // surplus is not available for reservations
  bank.nextSlot();
  const exit={kind:'exit',id:0n};
  const predicted=modeled(a,exit);
  assert.equal(predicted.transfers.length,2,'nonvacuous early exit');
  reject(a,[ix(a,exit),ix(a,exit)],true);  // real first success then second rejection
  assert.equal(f.free,0n);assert.equal(positions.get(0n).closed,false);
  bank.nextSlot(30-bank.slot());
  await apply(b,{kind:'exit',id:1n});  // mature payout with zero free rewards
  assert.equal(f.free,0n);assert.equal(f.reserved,18n);assert.equal(positions.get(1n).closed,true);
  await apply(a,exit);
  assert.equal(f.principal,0n);assert.equal(f.free,0n);assert.equal(f.reserved,0n);
  assert.equal(balances.get(keys.rewards),7n,'donation must remain uncredited');
  bank.nextSlot();
  const late={kind:'deposit',id:2n,amount:1n};
  assert.throws(()=>modeled(a,late));
  reject(a,[ix(a,late)]);
  bank.nextSlot();
  assert.throws(()=>modeled(b,{kind:'exit',id:1n}));
  reject(b,[ix(b,{kind:'exit',id:1n})]);
  console.log('Multi-owner local runtime: 5 accepted Farm transitions, 5 rejected transactions, uncredited donation, mature zero-free withdrawals, successful-first-instruction rollback; exact account bytes and CPI checked.');
});

/** Actual System Program CPI position lifecycle with no preallocated
 * program-owned position accounts. Farm/vaults still genesis fixtures. */
test('local Farm SBF: atomic PDA position creation, rent top-up, rollback and tombstone protection', {timeout:120000}, async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  assert.ok(artifact && /^[0-9a-f]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);
  assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(createHash('sha256').update(elf).digest('hex'),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10});
  bank.svm.addProgramFromFile(keys.program,artifact);
  // Separate synthetic transaction fee payer: actor lamport delta must
  // equal the rent top-up exactly, not include transaction fees.
  const feePayer=Keypair.fromSeed(Buffer.alloc(32,13));
  bank.fund(feePayer.publicKey,10);bank.fund(depositor.publicKey,10);
  let f=initial({farmId:0n,startSlot:10n,endSlot:40n,rateNum:1n,rateDen:100n});
  const positions=new Map(),rentBalances=new Map();
  const token=TOKEN_PROGRAM_ID.toBase58(),system=SystemProgram.programId.toBase58();
  const pos=id=>PublicKey.findProgramAddressSync([Buffer.from('position-v1'),pk(keys.farm).toBuffer(),le(id)],pk(keys.program))[0].toBase58();
  const set=(address,programAddress,data,lamports=10000000n)=>bank.svm.setAccount({address,programAddress,data,lamports,executable:false,space:BigInt(data.length)});
  for(const a of Object.values(snapshot().accounts))set(a.address,a.owner,a.data);
  set(keys.farm,keys.program,encodeFarm(f));set(keys.authority,system,Buffer.alloc(0));
  const min=bank.svm.minimumBalanceForRentExemption(81n);
  const prefund=bank.svm.minimumBalanceForRentExemption(0n);
  assert.ok(min>prefund&&prefund>0n);
  assert.equal(bank.acct(pos(0n)),null);assert.equal(bank.acct(pos(1n)),null);
  const protectedAddresses=[keys.farm,keys.mint,keys.principal,keys.rewards,keys.userToken,keys.authority,keys.depositor,pos(0n),pos(1n),pos(2n)];
  const saved=()=>protectedAddresses.map(address=>bank.acct(address));
  let expectedUserSol=BigInt(bank.acct(keys.depositor).lamports);
  const balances={principal:0n,rewards:0n,user:1000n};
  const roles={principal:keys.principal,rewards:keys.rewards,user:keys.userToken};
  const check=()=>{
    assert.deepEqual(Buffer.from(bank.acct(keys.farm).data[0],'base64'),encodeFarm(f));
    for(const [role,address] of Object.entries(roles)){
      const acct=bank.acct(address),owner=role==='user'?keys.depositor:keys.authority;
      assert.equal(acct.owner,token);assert.equal(acct.lamports,10000000);assert.equal(acct.executable,false);
      assert.deepEqual(Buffer.from(acct.data[0],'base64'),tokenData(owner,balances[role]));
    }
    assert.deepEqual(Buffer.from(bank.acct(keys.mint).data[0],'base64'),mintData(1000n));
    for(const [id,p] of positions){
      const acct=bank.acct(pos(id));assert.equal(acct.owner,keys.program);
      assert.equal(BigInt(acct.lamports),rentBalances.get(id));assert.equal(acct.executable,false);assert.equal(acct.space,81);
      assert.deepEqual(Buffer.from(acct.data[0],'base64'),encodePosition(p));
    }
    assert.equal(BigInt(bank.acct(keys.depositor).lamports),expectedUserSol);
    assert.equal(balances.principal,f.principal);assert.equal(balances.rewards,f.free+f.reserved);
    assert.equal(balances.principal+balances.rewards+balances.user,1000n);
  };
  const make=(action,creating=false)=>{
    const has=action.kind!=='fund';
    const data=action.kind==='fund'?Buffer.concat([Buffer.from([0]),le(action.amount)]):
      action.kind==='deposit'?Buffer.concat([Buffer.from([1]),le(action.id),le(action.amount)]):
      Buffer.concat([Buffer.from([2]),le(action.id)]);
    return new TransactionInstruction({programId:pk(keys.program),data,keys:[
      {pubkey:depositor.publicKey,isSigner:true,isWritable:true},
      {pubkey:pk(keys.farm),isSigner:false,isWritable:true},
      {pubkey:pk(keys.authority),isSigner:false,isWritable:false},
      {pubkey:pk(keys.mint),isSigner:false,isWritable:false},
      {pubkey:pk(keys.principal),isSigner:false,isWritable:true},
      {pubkey:pk(keys.rewards),isSigner:false,isWritable:true},
      {pubkey:pk(keys.userToken),isSigner:false,isWritable:true},
      {pubkey:TOKEN_PROGRAM_ID,isSigner:false,isWritable:false},
      ...(has?[{pubkey:pk(pos(action.id)),isSigner:false,isWritable:true}]:[]),
      ...(creating?[{pubkey:SystemProgram.programId,isSigner:false,isWritable:false}]:[])]});
  };
  const tx=(...ix)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ix);
  const send=async(...ix)=>bank.send(tx(...ix),[feePayer,depositor]);
  const predict=action=>plan(f,{...action,slot:BigInt(bank.slot()),owner:depositor.publicKey.toBuffer(),signed:true},
    action.kind==='exit'?positions.get(action.id):null);
  const apply=async(action,creating=false)=>{
    bank.nextSlot();const expected=predict(action);
    const old=creating?BigInt(bank.acct(pos(action.id))?.lamports??0):0n;
    const due=creating?(min>old?min-old:0n):0n;
    const sig=await send(make(action,creating));
    const receipt=bank.history.get(sig);assert.ok(receipt&&receipt.units>0);
    const index=receipt.top.findIndex(x=>x.programId===keys.program);
    assert.equal(receipt.inner.length,1);assert.equal(receipt.inner[0].index,index);
    const legs=receipt.inner[0].instructions;let j=0;
    const systemLeg=(accounts,data)=>{
      const leg=legs[j++];assert.ok(leg);assert.equal(leg.programId,system);
      assert.equal(leg.stackHeight,2);assert.deepEqual(leg.accounts,accounts);
      assert.deepEqual(Buffer.from(bs58.decode(leg.data)),data);
    };
    if(creating){
      if(due>0n)systemLeg([keys.depositor,pos(action.id)],Buffer.concat([Buffer.from([2,0,0,0]),le(due)]));
      systemLeg([pos(action.id)],Buffer.concat([Buffer.from([8,0,0,0]),le(81n)]));
      systemLeg([pos(action.id)],Buffer.concat([Buffer.from([1,0,0,0]),pk(keys.program).toBuffer()]));
      expectedUserSol-=due;rentBalances.set(action.id,old+due);
    }
    for(const t of expected.transfers){
      const leg=legs[j++];assert.ok(leg);assert.equal(leg.programId,token);assert.equal(leg.stackHeight,2);
      assert.deepEqual(leg.accounts,[roles[t.from],keys.mint,roles[t.to],t.from==='user'?keys.depositor:keys.authority]);
      assert.deepEqual(Buffer.from(bs58.decode(leg.data)),Buffer.concat([Buffer.from([12]),le(t.amount),Buffer.from([0])]));
      balances[t.from]-=t.amount;balances[t.to]+=t.amount;
    }
    assert.equal(j,legs.length,'no other CPI allowed');
    f=expected.farm;if(expected.position)positions.set(expected.position.id,expected.position);
    check();console.log('position lifecycle',action.kind,'create',creating,'rent top-up',String(due),'CU',receipt.units);
  };
  const reject=async(instructions,firstSucceeded=false)=>{
    const prior=saved();
    bank.nextSlot();
    const transaction=tx(...instructions);transaction.feePayer=feePayer.publicKey;
    transaction.recentBlockhash=bank.svm.latestBlockhash();transaction.sign(feePayer,depositor);
    const result=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[transaction.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(result.error?.code,-32002);
    const logs=result.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${keys.program} invoke [1]`).length,firstSucceeded?2:1);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${keys.program} failed:`)).length,1);
    assert.equal(logs.filter(l=>l===`Program ${keys.program} success`).length,firstSucceeded?1:0);
    assert.equal(logs.filter(l=>l===`Program ${system} success`).length,firstSucceeded?3:0);
    assert.equal(logs.filter(l=>l===`Program ${token} success`).length,firstSucceeded?1:0);
    assert.deepEqual(saved(),prior,'atomic position/rent/token rollback');
    check();
  };
  await apply({kind:'fund',amount:100n});
  const tooLarge={kind:'deposit',id:0n,amount:900n};
  await reject([make(tooLarge,true)]);assert.equal(bank.acct(pos(0n)),null);
  const d0={kind:'deposit',id:0n,amount:100n};
  // First instruction must create/fund/assign PDA and transfer tokens,
  // then duplicate nonce fails. No allocation or rent debit may survive.
  await reject([make(d0,true),make(d0,true)],true);assert.equal(bank.acct(pos(0n)),null);
  await apply(d0,true);
  // Real System Program transfer to an unallocated canonical PDA:
  // a third party's unsolicited lamports cannot block the next deposit.
  bank.nextSlot();
  await bank.send(new Transaction().add(SystemProgram.transfer({fromPubkey:feePayer.publicKey,toPubkey:pk(pos(1n)),lamports:Number(prefund)})),[feePayer]);
  assert.equal(bank.acct(pos(1n)).owner,system);
  assert.equal(BigInt(bank.acct(pos(1n)).lamports),prefund);
  assert.equal(bank.acct(pos(1n)).space,0);
  await apply({kind:'deposit',id:1n,amount:100n},true);
  await reject([make(d0,true)]); // cannot initialize an existing live position
  await apply({kind:'exit',id:0n});
  await reject([make(d0,true)]); // cannot recreate tombstone
  await apply({kind:'exit',id:1n});
  assert.equal(f.nextId,2n);assert.equal(f.principal,0n);assert.equal(f.reserved,0n);
  assert.equal(positions.get(0n).closed,true);assert.equal(positions.get(1n).closed,true);
  assert.equal(bank.acct(pos(2n)),null);
  console.log('Position lifecycle: fresh PDA and prefunded PDA created by actual System CPI; exact rent, rollback and tombstones matched.');
});

/** End-to-end local bootstrap: only the fixed mint and user ATA are
 * genesis token fixtures. Farm, vaults and position must be created by CPI.
 * Fixed immutable terms are not a production configuration. */
test('local Farm SBF: atomic farm/vault bootstrap, prefunding and end-to-end withdrawal', {timeout:120000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  assert.ok(artifact && /^[0-9a-f]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);
  assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');
  assert.equal(createHash('sha256').update(elf).digest('hex'),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10});
  bank.svm.addProgramFromFile(keys.program,artifact);
  const payer=depositor,feePayer=Keypair.fromSeed(Buffer.alloc(32,14));
  bank.fund(payer.publicKey,10);bank.fund(feePayer.publicKey,10);
  const token=TOKEN_PROGRAM_ID.toBase58(),system=SystemProgram.programId.toBase58();
  const pos=PublicKey.findProgramAddressSync([Buffer.from('position-v1'),pk(keys.farm).toBuffer(),le(0n)],pk(keys.program))[0].toBase58();
  const targets=[keys.farm,keys.principal,keys.rewards],sizes=[88,165,165];
  const protectedAddresses=[keys.depositor,keys.farm,keys.authority,keys.mint,keys.principal,keys.rewards,keys.userToken,pos];
  assert.equal(new Set(protectedAddresses).size,protectedAddresses.length);
  const min=size=>bank.svm.minimumBalanceForRentExemption(BigInt(size));
  const set=(address,data)=>bank.svm.setAccount({address,programAddress:token,data,lamports:10000000n,executable:false,space:BigInt(data.length)});
  set(keys.mint,mintData(1000n));set(keys.userToken,tokenData(keys.depositor,1000n));
  for(const address of [...targets,keys.authority,pos])assert.equal(bank.acct(address),null);
  const meta=(address,isWritable=false,isSigner=false)=>({pubkey:pk(address),isWritable,isSigner});
  const init=(data=Buffer.from([3]),principal=keys.principal)=>new TransactionInstruction({
    programId:pk(keys.program),data,keys:[
      meta(keys.depositor,true,true),meta(keys.farm,true),meta(keys.authority),
      meta(keys.mint),meta(principal,true),meta(keys.rewards,true),meta(token),meta(system)]});
  const tx=(...ix)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ix);
  const send=async(...ix)=>bank.send(tx(...ix),[feePayer,payer]);
  const all=()=>protectedAddresses.map(address=>bank.acct(address));
  const reject=(ixs,priorSuccess=false)=>{
    const prior=all();bank.nextSlot();
    const t=tx(...ixs);t.feePayer=feePayer.publicKey;t.recentBlockhash=bank.svm.latestBlockhash();t.sign(feePayer,payer);
    const response=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[t.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(response.error?.code,-32002);
    const logs=response.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${keys.program} invoke [1]`).length,priorSuccess?2:1);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${keys.program} failed:`)).length,1);
    assert.equal(logs.filter(l=>l===`Program ${keys.program} success`).length,priorSuccess?1:0);
    assert.equal(logs.filter(l=>l===`Program ${system} success`).length,priorSuccess?9:0);
    assert.equal(logs.filter(l=>l===`Program ${token} success`).length,priorSuccess?2:0);
    assert.deepEqual(all(),prior,'bootstrap rejection must restore all protected accounts and actor rent');
  };
  // Actual unsolicited SOL prefunding of a future vault and the
  // otherwise empty authority PDA, not preallocated program accounts.
  bank.nextSlot();
  const prefund=min(0);assert.ok(prefund>0n&&prefund<min(165));
  await bank.send(new Transaction().add(
    SystemProgram.transfer({fromPubkey:feePayer.publicKey,toPubkey:pk(keys.authority),lamports:Number(prefund)}),
    SystemProgram.transfer({fromPubkey:feePayer.publicKey,toPubkey:pk(keys.rewards),lamports:Number(prefund)})
  ),[feePayer]);
  assert.equal(bank.acct(keys.rewards).owner,system);
  assert.equal(bank.acct(keys.rewards).space,0);
  assert.equal(BigInt(bank.acct(keys.rewards).lamports),prefund);
  reject([init(Buffer.from([3,0]))]); // no caller-supplied terms
  reject([init(Buffer.from([3]),keys.rewards)]); // aliased vault
  const unsafeMint=mintData(1000n);unsafeMint[46]=1;payer.publicKey.toBuffer().copy(unsafeMint,50);
  set(keys.mint,unsafeMint);reject([init()]);set(keys.mint,mintData(1000n));
  reject([init(),init()],true); // first initialization must succeed, then roll back
  assert.equal(bank.acct(keys.farm),null);assert.equal(bank.acct(keys.principal),null);
  assert.equal(bank.acct(keys.rewards).owner,system);
  const original=targets.map(x=>BigInt(bank.acct(x)?.lamports??0));
  const funded=sizes.map((size,i)=>min(size)>original[i]?min(size):original[i]);
  const dues=funded.map((n,i)=>n-original[i]);
  let expectedSol=BigInt(bank.acct(keys.depositor).lamports);
  bank.nextSlot();
  const sig=await send(init());
  expectedSol-=dues.reduce((s,n)=>s+n,0n);
  const receipt=bank.history.get(sig);assert.ok(receipt&&receipt.units>0);
  const farmIndex=receipt.top.findIndex(x=>x.programId===keys.program);
  assert.equal(receipt.inner.length,1);assert.equal(receipt.inner[0].index,farmIndex);
  const legs=receipt.inner[0].instructions;
  const expectedLegs=[];
  for(const [i,target] of targets.entries()){
    if(dues[i]>0n)expectedLegs.push(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:pk(target),lamports:Number(dues[i])}));
    expectedLegs.push(SystemProgram.allocate({accountPubkey:pk(target),space:sizes[i]}));
    expectedLegs.push(SystemProgram.assign({accountPubkey:pk(target),programId:pk(i===0?keys.program:token)}));
  }
  for(const target of targets.slice(1))expectedLegs.push(createInitializeAccount3Instruction(pk(target),pk(keys.mint),pk(keys.authority),TOKEN_PROGRAM_ID));
  const exactLeg=(actual,want)=>{
    assert.equal(actual.programId,want.programId.toBase58());
    assert.equal(actual.stackHeight,2);
    assert.deepEqual(actual.accounts,want.keys.map(k=>k.pubkey.toBase58()));
    assert.deepEqual(Buffer.from(bs58.decode(actual.data)),Buffer.from(want.data));
  };
  assert.equal(legs.length,expectedLegs.length);
  for(const [i,want] of expectedLegs.entries())exactLeg(legs[i],want);
  let f=initial({farmId:0n,startSlot:20n,endSlot:60n,rateNum:1n,rateDen:100n});
  let p=null,posRent=0n;
  const balances={principal:0n,rewards:0n,user:1000n};
  const roles={principal:keys.principal,rewards:keys.rewards,user:keys.userToken};
  const checkAccount=(address,owner,lamports,data)=>{
    const a=bank.acct(address);assert.ok(a,'missing '+address);
    assert.equal(a.owner,owner);assert.equal(a.executable,false);assert.equal(BigInt(a.lamports),lamports);
    assert.equal(a.space,data.length);assert.deepEqual(Buffer.from(a.data[0],'base64'),data);
  };
  const check=()=>{
    checkAccount(keys.farm,keys.program,funded[0],encodeFarm(f));
    checkAccount(keys.principal,token,funded[1],tokenData(keys.authority,balances.principal));
    checkAccount(keys.rewards,token,funded[2],tokenData(keys.authority,balances.rewards));
    checkAccount(keys.mint,token,10000000n,mintData(1000n));
    checkAccount(keys.userToken,token,10000000n,tokenData(keys.depositor,balances.user));
    checkAccount(keys.authority,system,prefund,Buffer.alloc(0));
    checkAccount(keys.depositor,system,expectedSol,Buffer.alloc(0));
    if(p)checkAccount(pos,keys.program,posRent,encodePosition(p));else assert.equal(bank.acct(pos),null);
    assert.equal(balances.principal,f.principal);assert.equal(balances.rewards,f.free+f.reserved);
    assert.equal(balances.principal+balances.rewards+balances.user,1000n);
  };
  check();console.log('farm bootstrap CU',receipt.units,'exact system/token init legs',legs.length);
  reject([init()]);check(); // no reset of initialized terms
  bank.nextSlot(20-bank.slot());
  const apply=async(action,creating=false)=>{
    bank.nextSlot();
    const expected=plan(f,{...action,slot:BigInt(bank.slot()),owner:payer.publicKey.toBuffer(),signed:true},action.kind==='exit'?p:null);
    const has=action.kind!=='fund';
    const data=action.kind==='fund'?Buffer.concat([Buffer.from([0]),le(action.amount)]):
      action.kind==='deposit'?Buffer.concat([Buffer.from([1]),le(action.id),le(action.amount)]):
      Buffer.concat([Buffer.from([2]),le(action.id)]);
    const instruction=new TransactionInstruction({programId:pk(keys.program),data,keys:[
      meta(keys.depositor,true,true),meta(keys.farm,true),meta(keys.authority),meta(keys.mint),
      meta(keys.principal,true),meta(keys.rewards,true),meta(keys.userToken,true),meta(token),
      ...(has?[meta(pos,true)]:[]),...(creating?[meta(system)]:[])]});
    const sig=await send(instruction),r=bank.history.get(sig);
    assert.ok(r&&r.units>0);
    assert.equal(r.inner.length,1);assert.equal(r.inner[0].index,r.top.findIndex(x=>x.programId===keys.program));
    const wants=[];
    if(creating){
      assert.equal(p,null);posRent=min(81);
      wants.push(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:pk(pos),lamports:Number(posRent)}));
      wants.push(SystemProgram.allocate({accountPubkey:pk(pos),space:81}));
      wants.push(SystemProgram.assign({accountPubkey:pk(pos),programId:pk(keys.program)}));
      expectedSol-=posRent;
    }
    for(const t of expected.transfers){
      wants.push(createTransferCheckedInstruction(pk(roles[t.from]),pk(keys.mint),pk(roles[t.to]),
        pk(t.from==='user'?keys.depositor:keys.authority),t.amount,0,[],TOKEN_PROGRAM_ID));
      balances[t.from]-=t.amount;balances[t.to]+=t.amount;
    }
    assert.equal(r.inner[0].instructions.length,wants.length);
    wants.forEach((want,i)=>exactLeg(r.inner[0].instructions[i],want));
    f=expected.farm;if(expected.position)p=expected.position;
    check();console.log('bootstrapped Farm',action.kind,'CU',r.units);
  };
  await apply({kind:'fund',amount:100n});
  await apply({kind:'deposit',id:0n,amount:100n},true);
  await apply({kind:'exit',id:0n});
  assert.equal(f.nextId,1n);assert.equal(f.principal,0n);assert.equal(f.reserved,0n);assert.equal(p.closed,true);
  reject([init()]);check(); // cannot reinitialize after withdrawal either
  console.log('Bootstrap lifecycle: actual farm and both vaults created, exact rent and CPI, rollback, immutable terms, fresh position and withdrawal verified.');
});
