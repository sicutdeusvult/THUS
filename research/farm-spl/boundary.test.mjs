import {test} from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,unpackMint,unpackAccount } from '@solana/spl-token';
import { inspectFarmSnapshot,verifyFarmDelta,fixtureAddresses,U64_MAX } from './boundary.mjs';
import { keys,snapshot,ledger,tokenData } from './fixtures.mjs';

test('legacy layouts agree with independent SDK decoder and deterministic PDA/ATA identities',()=>{
  const s=snapshot({principal:100n,rewards:300n,user:600n,modeled:ledger(100n,200n,100n)});
  const info=r=>({...r,owner:new PublicKey(r.owner)});
  const mint=unpackMint(new PublicKey(keys.mint),info(s.accounts.mint),TOKEN_PROGRAM_ID);
  assert.equal(mint.supply,1000n);assert.equal(mint.decimals,0);
  assert.equal(mint.mintAuthority,null);assert.equal(mint.freezeAuthority,null);
  for(const k of ['principal','rewards','userToken']){
    const r=s.accounts[k],a=unpackAccount(new PublicKey(r.address),info(r),TOKEN_PROGRAM_ID);
    assert.equal(a.mint.toBase58(),keys.mint);assert.equal(a.amount,r.data.readBigUInt64LE(64));
    assert.equal(a.owner.toBase58(),k==='userToken'?keys.depositor:keys.authority);
    assert.equal(a.delegate,null);assert.equal(a.closeAuthority,null);
    assert.equal(a.isFrozen,false);assert.equal(a.isNative,false);
  }
  assert.deepEqual(fixtureAddresses(0n,keys.depositor),keys);
  assert.notEqual(fixtureAddresses(1n,keys.depositor).principal,keys.principal);
  assert.notEqual(keys.principal,keys.rewards);
  const r=inspectFarmSnapshot(s);
  assert.deepEqual(r.uncreditedSurplus,{principal:'0',rewards:'0'});
  assert.equal(r.authenticatedLedger,false);
});
test('rejects mint and account substitutions, unsupported owners/extensions, privileges and unsafe authority options',()=>{
  const mutations=[
    [s=>s.accounts.mint.data[45]=0,/not initialized/],
    [s=>s.accounts.mint.data[44]=6,/zero decimals/],
    [s=>s.accounts.mint.data.writeUInt32LE(1,0),/mint authority/],
    [s=>s.accounts.mint.data.writeUInt32LE(1,46),/freeze authority/],
    [s=>s.accounts.mint.data.writeUInt32LE(2,46),/invalid COption/],
    [s=>s.accounts.mint.owner=TOKEN_2022_PROGRAM_ID.toBase58(),/legacy SPL/],
    [s=>s.accounts.principal.owner=TOKEN_2022_PROGRAM_ID.toBase58(),/legacy SPL/],
    [s=>s.accounts.principal.data=Buffer.alloc(166),/layout length/],
    [s=>s.accounts.principal.executable=true,/executable/],
    [s=>s.accounts.principal.data[108]=2,/frozen/],
    [s=>s.accounts.principal.data[108]=0,/uninitialized/],
    [s=>s.accounts.principal.data.writeUInt32LE(1,72),/delegate/],
    [s=>s.accounts.principal.data.writeUInt32LE(1,109),/native account/],
    [s=>s.accounts.principal.data.writeBigUInt64LE(1n,121),/delegated amount/],
    [s=>s.accounts.principal.data.writeUInt32LE(1,129),/close authority/],
    [s=>s.accounts.principal.data.writeUInt32LE(7,129),/invalid COption/],
    [s=>s.accounts.principal.data[0]^=1,/wrong mint/],
    [s=>s.accounts.principal.data[32]^=1,/wrong token authority/],
    [s=>s.accounts.principal.address=keys.rewards,/address mismatch/],
    [s=>s.accounts.rewards=s.accounts.principal,/address mismatch/],
    [s=>s.accounts.userToken.data=tokenData(keys.authority,1000n),/wrong token authority/],
  ];
  for(const [mutate,error] of mutations){const s=snapshot();mutate(s);assert.throws(()=>inspectFarmSnapshot(s),error);}
});
test('ledger liabilities, exact units, aggregate supply and uncredited donations',()=>{
  assert.throws(()=>inspectFarmSnapshot(snapshot({modeled:ledger(1n)})),/principal vault deficit/);
  assert.throws(()=>inspectFarmSnapshot(snapshot({modeled:ledger(0n,1n)})),/reward vault deficit/);
  const s=snapshot();s.ledger.rewardBalance='1';assert.throws(()=>inspectFarmSnapshot(s),/reward ledger insolvent/);
  assert.throws(()=>inspectFarmSnapshot(snapshot({principal:1n})),/exceed fixed mint supply/);
  for(const bad of ['1.5','-1','01',String(U64_MAX+1n),1,NaN]){const v=snapshot();v.ledger.principalClaims=bad;assert.throws(()=>inspectFarmSnapshot(v));}
  const donation=snapshot({principal:105n,rewards:303n,user:592n,modeled:ledger(100n,200n,100n)});
  assert.deepEqual(inspectFarmSnapshot(donation).uncreditedSurplus,{principal:'5',rewards:'3'});
});
test('fund, deposit, and modeled exit deltas account for principal and finite rewards',()=>{
  const a=snapshot(),b=snapshot({rewards:300n,user:700n,modeled:ledger(0n,300n)});
  assert.deepEqual(verifyFarmDelta(a,b,{kind:'fund',amount:'300'}).observedDelta,{principal:'0',rewards:'300',user:'-300'});
  const c=snapshot({principal:100n,rewards:300n,user:600n,modeled:ledger(100n,290n,10n)});
  assert.equal(verifyFarmDelta(b,c,{kind:'deposit',amount:'100',reserved:'10'}).checked,true);
  const d=snapshot({principal:0n,rewards:295n,user:705n,modeled:ledger(0n,295n),slot:15});
  assert.equal(verifyFarmDelta(c,d,{kind:'exit',amount:'100',reserved:'10',rewardPaid:'5'}).checked,true);
  assert.throws(()=>verifyFarmDelta(c,d,{kind:'exit',amount:'100',reserved:'10',rewardPaid:'11'}),/reward exceeds/);
  assert.throws(()=>verifyFarmDelta(b,c,{kind:'deposit',amount:'100',reserved:'11'}),/liability delta/);
  assert.throws(()=>verifyFarmDelta(b,c,{kind:'deposit',amount:'99',reserved:'10'}),/transfer delta/);
});
test('delta verifier rejects hidden mutations, altered context and spending untracked balances',()=>{
  const a=snapshot(),b=snapshot({rewards:300n,user:700n,modeled:ledger(0n,300n)});
  const t={kind:'fund',amount:'300'};
  b.accounts.rewards.data[76]=1;assert.throws(()=>verifyFarmDelta(a,b,t),/non-amount token bytes/);
  b.accounts.rewards.data[76]=0;
  b.accounts.mint.data[4]=1;assert.throws(()=>verifyFarmDelta(a,b,t),/mint bytes changed/);
  b.accounts.mint.data[4]=0;b.accounts.userToken.lamports++;
  assert.throws(()=>verifyFarmDelta(a,b,t),/lamports changed/);
  b.accounts.userToken.lamports--;b.contextSlot=9;
  assert.throws(()=>verifyFarmDelta(a,b,t),/backwards/);
  const surplus=snapshot({principal:5n,user:995n});
  assert.throws(()=>verifyFarmDelta(a,surplus,{kind:'deposit',amount:'5',reserved:'0'}),/liability delta/);
});


test('funding and deposit preserve existing donations without crediting them as liabilities',()=>{
  const a=snapshot({principal:5n,rewards:3n,user:992n,modeled:ledger()});
  const b=snapshot({principal:5n,rewards:303n,user:692n,modeled:ledger(0n,300n)});
  const c=snapshot({principal:105n,rewards:303n,user:592n,modeled:ledger(100n,290n,10n)});
  assert.equal(verifyFarmDelta(a,b,{kind:'fund',amount:'300'}).checked,true);
  assert.equal(verifyFarmDelta(b,c,{kind:'deposit',amount:'100',reserved:'10'}).checked,true);
  assert.deepEqual(inspectFarmSnapshot(c).uncreditedSurplus,{principal:'5',rewards:'3'});
  const credited=snapshot({principal:105n,rewards:303n,user:592n,modeled:ledger(105n,293n,10n)});
  assert.throws(()=>verifyFarmDelta(b,credited,{kind:'deposit',amount:'100',reserved:'10'}),/liability delta/);
});
