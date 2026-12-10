import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LIMITS,initialWalletCampaign,transition} from './wallet-exit-policy.mjs';
import {proposeRecovery} from './unused-reward-proposal.mjs';
const U=1000000n,DAY=86400n,END=LIMITS.duration;
const terms={treasuryOwner:'synthetic-treasury',treasuryTokenAccount:'synthetic-treasury-ata',mint:'synthetic-mint'};
const accounts=s=>({principalVault:{address:'principal-vault',mint:terms.mint,balance:s.principal+7n,canonicalSafeVault:true},
  rewardVault:{address:'reward-vault',mint:terms.mint,balance:s.free+s.reserved+11n,canonicalSafeVault:true},
  recipient:{address:terms.treasuryTokenAccount,owner:terms.treasuryOwner,mint:terms.mint,balance:13n,
    legacyInitializedNonNative:true,delegate:null,closeAuthority:null}});
const event=(kind,at,amount=0n)=>({kind,at:String(at),wallet:'user',id:'0',signed:true,amount:String(amount)});
const step=(s,e)=>transition(s,e).state;
const quote=(s,at=END,closed=false,a=accounts(s),t=terms)=>proposeRecovery(s,closed,at,t,a);
test('zero participation: only credited reserve, not donations or principal vault, is recoverable after end',()=>{
  const s=initialWalletCampaign(),before=structuredClone(s),a=accounts(s),old=structuredClone(a);
  const p=quote(s,END,false,a);
  assert.equal(p.transferRaw,LIMITS.budget);assert.equal(p.principalTransferRaw,0n);
  assert.equal(p.principalVaultAfter,7n);assert.equal(p.rewardVaultAfter,11n);
  assert.equal(p.recipientAfter,13n+LIMITS.budget);
  assert.equal(p.paid+p.recovered,LIMITS.budget);assert.equal(p.freeAfter,0n);
  assert.deepEqual(s,before);assert.deepEqual(a,old);
});
test('early, regressed, noncanonical time and replay fail closed',()=>{
  const s=initialWalletCampaign();
  assert.throws(()=>quote(s,END-1n),/not ended/);
  assert.throws(()=>quote(s,END,true),/already closed/);
  assert.throws(()=>quote(s,Number(END)),/raw u64/);
  const later=step(s,{kind:'advance',at:String(END+1n)});
  assert.throws(()=>quote(later,END),/regressed/);
});
test('mature active and fully claimed positions block recovery even if reward commitment is zero',()=>{
  let s=step(initialWalletCampaign(),event('deposit',0n,LIMITS.minimum));
  assert.throws(()=>quote(s),/liabilities/);
  s=step(s,event('claim',END));
  assert.equal(s.reserved,0n);assert.equal(s.principal,LIMITS.minimum);
  assert.throws(()=>quote(s),/liabilities/);
  s=step(s,event('requestExit',END));
  assert.throws(()=>quote(s,END+6n*DAY),/liabilities/);
  s=step(s,event('exit',END+7n*DAY));
  const p=quote(s,END+7n*DAY);
  assert.equal(p.paid,109500n*U);assert.equal(p.transferRaw,LIMITS.budget-p.paid);
});
test('early exit returns unused commitment to free but does not permit early treasury recovery',()=>{
  let s=step(initialWalletCampaign(),event('deposit',0n,LIMITS.walletCap));
  s=step(s,event('requestExit',0n));s=step(s,event('exit',7n*DAY));
  assert.equal(s.paid,3500n*U);assert.throws(()=>quote(s,7n*DAY),/not ended/);
  const p=quote(s);assert.equal(p.transferRaw,LIMITS.budget-s.paid);
  assert.equal(p.paid+p.recovered,LIMITS.budget);
});
test('fixed destination, recipient authorities, mint, vault safety and aliases reject',()=>{
  const s=initialWalletCampaign();
  for(const change of [a=>a.recipient.address='other',a=>a.recipient.owner='other',
    a=>a.recipient.mint='other',a=>a.recipient.delegate='other',a=>a.recipient.closeAuthority='other',
    a=>a.recipient.legacyInitializedNonNative=false,a=>a.rewardVault.canonicalSafeVault=false,
    a=>a.principalVault.mint='other',a=>a.principalVault.address=a.rewardVault.address,
    a=>a.rewardVault.address=a.recipient.address]){
    const a=accounts(s);change(a);const old=structuredClone(a);
    assert.throws(()=>quote(s,END,false,a));assert.deepEqual(a,old);
  }
  assert.throws(()=>quote(s,END,false,accounts(s),{...terms,treasuryOwner:''}));
});
test('physical deficit and u64 overflow reject without mutating state',()=>{
  const s=initialWalletCampaign();
  for(const change of [a=>a.rewardVault.balance=s.free-1n,a=>a.recipient.balance=(1n<<64n)-1n,
    a=>a.principalVault.balance=-1n,a=>a.rewardVault.balance=1n<<64n]){
    const a=accounts(s);change(a);const old=structuredClone(a);
    assert.throws(()=>quote(s,END,false,a));assert.deepEqual(a,old);
  }
});
