// Actual legacy SPL Token instruction execution in the existing pinned local
// LiteSVM harness. Direct funding/deposit token legs only; no Farm program or
// PDA-signed exit exists yet. The local bank does not use any external RPC.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PublicKey,Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,createTransferCheckedInstruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {depositor,keys,snapshot,ledger} from './fixtures.mjs';
import {inspectFarmSnapshot,verifyFarmDelta} from './boundary.mjs';

test('local SPL runtime: exact funding and deposit legs, rollback, PDA authority rejection, uncredited donation', {timeout:120000},async()=>{
  const missing=svmMissing();assert.equal(missing,'','Pinned local bank and fixtures required: '+missing);
  const bank=startBank();
  bank.fund(depositor.publicKey,10);
  const initial=snapshot();
  for(const a of Object.values(initial.accounts)){
    bank.svm.setAccount({address:a.address,lamports:BigInt(a.lamports),data:a.data,
      programAddress:a.owner,executable:false,space:BigInt(a.data.length)});
  }
  const observation=modeled=>{
    const accounts=Object.fromEntries(Object.entries(initial.accounts).map(([name,a])=>{
      const r=bank.acct(a.address);assert.ok(r,'missing '+name);
      return [name,{address:a.address,owner:r.owner,lamports:r.lamports,executable:r.executable,data:Buffer.from(r.data[0],'base64')}];
    }));
    return {...initial,contextSlot:bank.slot(),ledger:modeled,accounts};
  };
  const pk=s=>new PublicKey(s);
  const transfer=(source,dest,amount,authority=depositor.publicKey)=>createTransferCheckedInstruction(
    pk(source),pk(keys.mint),pk(dest),authority,amount,0,[],TOKEN_PROGRAM_ID);
  const send=async(...ix)=>{bank.nextSlot();return bank.send(new Transaction().add(...ix),[depositor]);};
  const a=observation(ledger());
  assert.equal(inspectFarmSnapshot(a).observed.user,'1000');
  await send(transfer(keys.userToken,keys.rewards,300n));
  const b=observation(ledger(0n,300n));
  assert.equal(verifyFarmDelta(a,b,{kind:'fund',amount:'300'}).checked,true);
  await send(transfer(keys.userToken,keys.principal,100n));
  const c=observation(ledger(100n,290n,10n));
  assert.equal(verifyFarmDelta(b,c,{kind:'deposit',amount:'100',reserved:'10'}).checked,true);
  // A real local transaction with a valid first token leg and a failing
  // second leg. Account bytes must remain identical after transaction failure.
  await assert.rejects(send(transfer(keys.userToken,keys.principal,1n),
    transfer(keys.userToken,keys.rewards,1000n)),/Custom|custom program error|insufficient funds/i);
  const rolled=observation(c.ledger);
  assert.deepEqual(rolled.accounts,c.accounts);
  // An unrelated user signature is not the vault PDA's signature.
  await assert.rejects(send(transfer(keys.principal,keys.userToken,1n)),/Custom|custom program error|owner mismatch/i);
  assert.deepEqual(observation(c.ledger).accounts,c.accounts);
  // Direct external transfer is an uncredited donation, not a modeled deposit.
  await send(transfer(keys.userToken,keys.principal,5n));
  const donated=observation(c.ledger);
  assert.deepEqual(inspectFarmSnapshot(donated).uncreditedSurplus,{principal:'5',rewards:'0'});
  assert.equal(inspectFarmSnapshot(donated).observed.principal,'105');
  assert.equal(inspectFarmSnapshot(donated).modeled.principalClaims,'100');
  console.log('Farm SPL fixture: real token funding/deposit legs, transaction rollback, vault authority rejection and uncredited surplus passed.');
});
