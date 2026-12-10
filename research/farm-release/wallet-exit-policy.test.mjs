import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LIMITS,PROFILE,initialWalletCampaign,transition,check} from './wallet-exit-policy.mjs';
const U=1000000n,DAY=86400n,WEEK=7n*DAY,END=365n*DAY;
const units=n=>BigInt(n)*U;
const dep=(wallet,id,amount,at=0n)=>({kind:'deposit',wallet,id:String(id),amount:String(amount),at:String(at),signed:true});
const act=(kind,wallet,id,at)=>({kind,wallet,id:String(id),at:String(at),signed:true});
const apply=(s,e)=>transition(s,e).state;
const rejected=(s,e,match)=>{
  const prior=structuredClone(s);
  assert.throws(()=>transition(s,e),match);
  assert.deepEqual(s,prior,'rejected transition changed input');
};
test('confirmed raw terms, rate, capacity and delay are exact',()=>{
  assert.equal(PROFILE.decimals,6);
  assert.equal(LIMITS.budget,units(60000000));assert.equal(LIMITS.cap,units(164000000));
  assert.equal(LIMITS.minimum,units(300000));assert.equal(LIMITS.walletCap,units(500000));
  assert.equal(LIMITS.duration,END);assert.equal(LIMITS.delay,WEEK);
  assert.equal(LIMITS.num,1n);assert.equal(LIMITS.den,86400000n);
  assert.equal(LIMITS.fullRewardUpper,units(59860000));assert.equal(LIMITS.margin,units(140000));
});
test('exact minimum and maximum admitted, one raw unit outside rejected',()=>{
  const s=initialWalletCampaign();
  rejected(s,dep('a',0,LIMITS.minimum-1n),/wallet deposit bounds/);
  rejected(s,dep('a',0,LIMITS.walletCap+1n),/wallet deposit bounds/);
  assert.equal(apply(s,dep('a',0,LIMITS.minimum)).principal,LIMITS.minimum);
  assert.equal(apply(s,dep('a',0,LIMITS.walletCap)).principal,LIMITS.walletCap);
});
test('wallet cannot split deposits, change owner, or bypass signature',()=>{
  const s=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  rejected(s,dep('a',1,LIMITS.minimum),/active position/);
  rejected(s,{...dep('b',1,LIMITS.minimum),signed:false},/signature/);
  for(const kind of ['claim','requestExit','exit']){
    rejected(s,act(kind,'b',0,DAY),/owner/);
    rejected(s,{...act(kind,'a',0,DAY),signed:false},/signature/);
  }
  rejected(s,dep('b',0,LIMITS.minimum),/nonce/);
});
test('328 maximum wallets fill cap; pending exits do not release capacity',()=>{
  let s=initialWalletCampaign();
  for(let i=0;i<328;i++)s=apply(s,dep('w'+i,i,LIMITS.walletCap));
  assert.equal(s.principal,LIMITS.cap);assert.equal(s.reserved,units(59860000));
  rejected(s,dep('extra',328,LIMITS.minimum),/global deposit capacity/);
  s=apply(s,act('requestExit','w0',0,0n));
  rejected(s,dep('extra',328,LIMITS.minimum,DAY),/global deposit capacity/);
  rejected(s,act('exit','w0',0,WEEK-1n),/waiting period/);
  const r=transition(s,act('exit','w0',0,WEEK));
  assert.equal(r.receipt.principalOut,LIMITS.walletCap);
  assert.equal(r.receipt.rewardOut,units(3500));
  s=apply(r.state,dep('extra',328,LIMITS.walletCap,WEEK));
  assert.equal(s.principal,LIMITS.cap);assert.ok(check(s));
});
test('546 minimum wallets admitted, residual 200k cannot admit another',()=>{
  let s=initialWalletCampaign();
  for(let i=0;i<546;i++)s=apply(s,dep('w'+i,i,LIMITS.minimum));
  assert.equal(LIMITS.cap-s.principal,units(200000));
  rejected(s,dep('extra',546,LIMITS.minimum),/global deposit capacity/);
});
test('delay starts at first request, not deposit age, and cannot reset',()=>{
  let s=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  rejected(s,act('exit','a',0,30n*DAY),/waiting period/);
  const request=transition(s,act('requestExit','a',0,30n*DAY));
  s=request.state;assert.equal(request.receipt.readyAt,37n*DAY);
  rejected(s,act('requestExit','a',0,31n*DAY),/already requested/);
  rejected(s,act('exit','a',0,37n*DAY-1n),/waiting period/);
  const out=transition(s,act('exit','a',0,37n*DAY));
  assert.equal(out.receipt.principalOut,LIMITS.minimum);
  assert.equal(out.receipt.rewardOut,units(11100));assert.equal(out.state.principal,0n);
});
test('claims before and during delay, then exact remaining reward plus principal',()=>{
  let s=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  let r=transition(s,act('claim','a',0,10n*DAY));s=r.state;
  assert.equal(r.receipt.rewardOut,units(3000));assert.equal(r.receipt.principalOut,0n);
  s=apply(s,act('requestExit','a',0,10n*DAY));
  r=transition(s,act('claim','a',0,13n*DAY));s=r.state;
  assert.equal(r.receipt.rewardOut,units(900));
  assert.equal(s.principal,LIMITS.minimum);
  rejected(s,act('claim','a',0,13n*DAY),/no additional/);
  r=transition(s,act('exit','a',0,17n*DAY));s=r.state;
  assert.equal(r.receipt.rewardOut,units(1200));assert.equal(r.receipt.principalOut,LIMITS.minimum);
  assert.equal(s.paid,units(5100));assert.equal(s.reserved,0n);assert.equal(s.free,LIMITS.budget-s.paid);
  rejected(s,act('exit','a',0,18n*DAY),/owner or nonce/);
  s=apply(s,dep('a',1,LIMITS.walletCap,18n*DAY));
  rejected(s,act('exit','a',0,25n*DAY),/owner or nonce/);
});
test('frequent fractional claims telescope to same rounded cumulative total',()=>{
  let s=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  for(let t=1n;t<=17n;t++)s=apply(s,act('claim','a',0,t));
  let q=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  q=apply(q,act('claim','a',0,17n));
  assert.equal(s.paid,q.paid);
  assert.equal(s.paid,LIMITS.minimum*17n/LIMITS.den);
  assert.equal(s.reserved,q.reserved);
});
test('campaign end stops accrual but never confiscates principal during delay',()=>{
  let s=apply(initialWalletCampaign(),dep('a',0,LIMITS.walletCap));
  s=apply(s,act('requestExit','a',0,END-DAY));
  s=apply(s,act('claim','a',0,END));
  assert.equal(s.paid,units(182500));assert.equal(s.principal,LIMITS.walletCap);
  rejected(s,act('exit','a',0,END),/waiting period/);
  rejected(s,dep('b',1,LIMITS.minimum,END),/campaign closed/);
  rejected(s,act('claim','a',0,END+DAY),/no additional/);
  const r=transition(s,act('exit','a',0,END+6n*DAY));
  assert.equal(r.receipt.principalOut,LIMITS.walletCap);
  assert.equal(r.receipt.rewardOut,0n);assert.equal(r.state.paid,units(182500));
  rejected(r.state,{kind:'advance',at:String(END)},/regressed time/);
});
test('full capacity, all wallets claim and request, exit and rotate at week boundary',()=>{
  let s=initialWalletCampaign();
  for(let i=0;i<328;i++)s=apply(s,dep('w'+i,i,LIMITS.walletCap));
  for(let i=0;i<328;i++)s=apply(s,act('requestExit','w'+i,i,0n));
  for(let i=0;i<328;i++)s=apply(s,act('claim','w'+i,i,DAY));
  assert.equal(s.paid,units(164000));assert.equal(s.principal,LIMITS.cap);
  for(let i=0;i<328;i++){
    s=apply(s,act('exit','w'+i,i,WEEK));
    s=apply(s,dep('w'+i,328+i,LIMITS.walletCap,WEEK));
  }
  assert.equal(s.paid,units(1148000));assert.equal(s.principal,LIMITS.cap);
  for(let i=0;i<328;i++)s=apply(s,act('requestExit','w'+i,328+i,END-WEEK));
  for(let i=0;i<328;i++)s=apply(s,act('exit','w'+i,328+i,END));
  assert.equal(s.principal,0n);assert.equal(s.reserved,0n);
  assert.equal(s.paid,units(59860000));assert.equal(s.free,units(140000));assert.ok(check(s));
});
test('time and nonce encoding, deadline overflow and unrecognized action fail closed',()=>{
  let s=apply(initialWalletCampaign(),dep('a',0,LIMITS.minimum));
  rejected(s,act('requestExit','a',0,(1n<<64n)-1n),/deadline overflow/);
  rejected(s,{...act('requestExit','a',0,DAY),at:86400},/exact u64/);
  rejected(s,act('cancelExit','a',0,DAY),/unknown action/);
  rejected(s,act('claim','a',0,0n),/no additional/);
});
