// Compare synthetic modeled transfers with actual System instructions in the
// existing local LiteSVM harness. No RPC outside this process; no live keys.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { startBank, svmMissing } from '../tests/helpers/bank.mjs';

const bin=path.resolve('research/solanalib/.lake/build/bin/thus-simulator');
assert.ok(fs.existsSync(bin),'build the native Simulator before differential tests');
const missing=svmMissing();
assert.equal(missing,'','the pinned local bank and fixtures must be installed: '+missing);
const model=(a,b,steps,status=0)=>{
  const args=['replay',String(a),String(b),...steps.map(([dir,n])=>dir+':'+n+':1:1:1')];
  const r=spawnSync(bin,args,{encoding:'utf8',timeout:10000});
  if(r.error)throw r.error;
  assert.equal(r.status,status,r.stderr+'\n'+r.stdout);
  return JSON.parse(r.stdout);
};
const identity=JSON.parse(execFileSync(bin,['identity'],{encoding:'utf8'}));
const B=startBank();
const key=n=>Keypair.fromSeed(Buffer.alloc(32,n)); // fixed synthetic test-only keys
let serial=0;
const fixture=()=>{
  const keys=[key(10+serial++),key(10+serial++),key(10+serial++)];
  const [a,b,payer]=keys;
  for(const k of keys)B.fund(k.publicKey,2);
  return {a,b,payer};
};
const balance=k=>B.lamports(k.publicKey.toBase58());
const balances=({a,b})=>({a:String(balance(a)),b:String(balance(b)),total:String(balance(a)+balance(b)+1)});
const instruction=(f,[direction,amount])=>SystemProgram.transfer({
  fromPubkey:(direction==='A'?f.a:f.b).publicKey,
  toPubkey:(direction==='A'?f.b:f.a).publicKey,
  lamports:amount
});
const send=async(f,steps)=>{
  const tx=new Transaction().add(...steps.map(step=>instruction(f,step)));
  const froms=[...new Set(steps.map(([dir])=>dir))].map(dir=>dir==='A'?f.a:f.b);
  B.nextSlot();
  return B.send(tx,[f.payer,...froms]);
};
const cases=[];
for(const steps of [
  [['A',7_000_000],['B',3_000_000]],
  [['B',50_000],['B',1],['A',50_001]],
  [['A',0],['B',1],['A',1]],
]){
  const f=fixture(), before=balances(f), payerBefore=balance(f.payer);
  const expected=model(before.a,before.b,steps);
  assert.deepEqual(expected.initial,before);
  const observed=[];
  for(const step of steps){await send(f,[step]);observed.push(balances(f));}
  assert.deepEqual(observed,expected.trace);
  assert.deepEqual(balances(f),expected.final);
  assert.ok(balance(f.payer)<payerBefore,'fees were paid by the separate payer');
  cases.push({kind:'sequential successful instructions',steps,before,expected:expected.trace,observed});
}
{
  const f=fixture(),before=balances(f),payerBefore=balance(f.payer);
  const steps=[['A',7000000],['B',3000000]];
  const expected=model(before.a,before.b,steps);
  await send(f,steps);
  assert.deepEqual(balances(f),expected.final);
  assert.ok(balance(f.payer)<payerBefore);
  cases.push({kind:'successful multi-instruction transaction',steps,before,expected:expected.final,observed:balances(f)});
}
{
  const f=fixture(),before=balances(f);
  const steps=[['A',7000000],['B',Number(before.b)+7000001]];
  const expected=model(before.a,before.b,steps,1);
  assert.equal(expected.failedStep,1);
  assert.equal(expected.error,'insufficient-funds');
  await assert.rejects(()=>send(f,steps),/Custom\(1\)|custom program error: 0x1|insufficient (?:funds|lamports)|Custom.*1/i);
  assert.deepEqual(balances(f),before);
  assert.deepEqual(expected.retained,before);
  cases.push({kind:'failed second instruction; observed account rollback',steps,before,expected:expected.retained,observed:balances(f),failedStep:1});
}
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const report={schema:1,scope:'local differential fixtures; not proof of bytecode or transaction equivalence',
  model:identity,modelBinarySha256:hash(bin),lockSha256:hash('research/solanalib/lake-manifest.json'),
  localRuntime:'LiteSVM 1.4.0 (pinned existing fixture harness)',
  assumptions:['two distinct System-owned accounts','separate funded fee payer','signed writable transfers','synthetic program account contributes one to modeled total','no live network'],
  cases};
fs.writeFileSync('research/solanalib/simulator-differential.json',JSON.stringify(report,null,2)+'\n');
console.log('Simulator: '+cases.length+' local LiteSVM differential scenarios passed.');
