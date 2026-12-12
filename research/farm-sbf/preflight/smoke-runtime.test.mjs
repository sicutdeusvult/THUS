// Dependency-free local compiler smoke, never a Farm executable or live transaction.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Keypair,PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {startBank,svmMissing} from '../../../tests/helpers/bank.mjs';

test('exact generated SBPFv0 ELF loads and executes in pinned local LiteSVM', {timeout:120000}, async()=>{
  const artifact=process.env.THUS_SBF_SMOKE_FILE, record=process.env.THUS_SBF_SMOKE_RECORD;
  assert.ok(artifact && record && process.env.THUS_SBF_RUNTIME_REPORT,'smoke evidence paths required');
  const info=JSON.parse(readFileSync(record,'utf8')), bytes=readFileSync(artifact);
  const digest=createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest,info.sha256);
  assert.equal(bytes.length,info.bytes);
  assert.equal(info.machine,263);assert.equal(info.flags,0);assert.equal(info.elfType,3);
  assert.equal(bytes.readUInt16LE(18),263);assert.equal(bytes.readUInt32LE(48),0);
  assert.equal(info.farmCompiled,false);
  assert.equal(svmMissing(),'','pinned LiteSVM fixtures required; never skip');
  const bank=startBank({slot:10});
  const program=new PublicKey(Buffer.alloc(32,9));
  bank.svm.addProgramFromFile(program.toBase58(),artifact);
  const payer=Keypair.fromSeed(Buffer.alloc(32,11));
  bank.fund(payer.publicKey,1);
  const tx=new Transaction().add(new TransactionInstruction({programId:program,keys:[],data:Buffer.alloc(0)}));
  const sig=await bank.send(tx,[payer]);
  const receipt=bank.history.get(sig);
  assert.ok(receipt,'missing successful local execution receipt');
  assert.ok(receipt.units>0,'non-vacuous compute usage required');
  assert.ok(receipt.logs.some(x=>x===`Program ${program.toBase58()} success`),'missing program success log');
  const result={scope:'dependency-free SBFv0 smoke in local LiteSVM, not Farm',sha256:digest,
    runtime:'LiteSVM 1.4.0',computeUnits:receipt.units,success:true,farmCompiled:false,mainnetOperation:false};
  writeFileSync(process.env.THUS_SBF_RUNTIME_REPORT,JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
});
