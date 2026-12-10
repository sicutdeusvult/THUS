// First bounded real-SBF fixture. Run ONLY with a reviewed local build;
// no network RPC or user keys. An absent binary is a hard failure, not skip.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {depositor,keys,snapshot} from '../farm-spl/fixtures.mjs';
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
