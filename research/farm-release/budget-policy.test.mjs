import {test} from 'node:test';
import assert from 'node:assert/strict';
import {budgetPolicy,rewardEnvelope,quote,simulateCampaign} from './budget-policy.mjs';
const U=1000000n,raw=n=>String(BigInt(n)*U);
const annual={budgetRaw:raw(60000000),durationTicks:'365',fullTermRateNum:'365',fullTermRateDen:'1000',principalCapRaw:raw(164000000)};
test('60M example: exact 164M capacity, 36.5% full term and 140k margin',()=>{
  const p=budgetPolicy(annual);
  assert.equal(p.maxCap,164383561643835n);
  assert.equal(p.num,1n);assert.equal(p.den,1000n);
  assert.equal(p.fullRewardUpper,60000000n*U-140000n*U);
  assert.equal(p.margin,140000n*U);
  assert.equal(quote(p,raw(1000000),'0','365').earnedReward,365000n*U);
  assert.equal(quote(p,raw(1000000),'30','365').earnedReward,335000n*U);
  assert.equal(rewardEnvelope(p,'364'),59696000n*U);
});
test('calendar-second example has same full reward, no slot conversion assumption',()=>{
  const p=budgetPolicy({...annual,durationTicks:'31536000'});
  assert.equal(p.num,1n);assert.equal(p.den,86400000n);
  assert.equal(rewardEnvelope(p,'86400'),164000n*U);
  assert.equal(rewardEnvelope(p,'31536000'),59860000n*U);
});
test('one raw unit above exact maximum capacity rejects, exact maximum accepts',()=>{
  const p=budgetPolicy(annual);
  assert.throws(()=>budgetPolicy({...annual,principalCapRaw:String(p.maxCap+1n)}),/capacity/);
  const max=budgetPolicy({...annual,principalCapRaw:String(p.maxCap)});
  assert.ok(max.fullRewardUpper<=max.budget);
  assert.ok(rewardEnvelope(max,'364')<max.budget);
});
test('full capacity, 365 daily rotations cannot accelerate reward payout',()=>{
  const events=[];
  for(let day=0;day<365;day++){
    events.push({kind:'open',id:String(day),amount:annual.principalCapRaw,at:String(day)},
      {kind:'exit',id:String(day),at:String(day+1)});
  }
  const {trace}=simulateCampaign(annual,events);
  assert.equal(trace.length,730);
  assert.equal(trace.at(-1).paid,59860000n*U);
  assert.equal(trace.at(-1).remainingRewardVault,140000n*U);
  assert.ok(trace.filter(s=>s.elapsed<365n).every(s=>s.paid<60000000n*U));
});
test('late entry and early exits free unused rewards without speeding the envelope',()=>{
  const r=simulateCampaign(annual,[
    {kind:'open',id:'0',amount:raw(1000000),at:'0'},
    {kind:'exit',id:'0',at:'30'},
    {kind:'open',id:'1',amount:raw(164000000),at:'30'},
    {kind:'exit',id:'1',at:'365'}]);
  assert.equal(r.trace[1].reward,30000n*U);
  assert.equal(r.trace[1].free,59970000n*U);
  assert.equal(r.trace.at(-1).paid,54970000n*U);
  assert.equal(r.trace.at(-1).principal,0n);
});
test('cap, late deposits, repeated redemption and regressed clock reject',()=>{
  const first={kind:'open',id:'0',amount:annual.principalCapRaw,at:'0'};
  for(const events of [[first,{kind:'open',id:'1',amount:'1',at:'1'}],
    [{...first,at:'365'}],[first,{kind:'exit',id:'0',at:'1'},{kind:'exit',id:'0',at:'2'}],
    [{...first,at:'2'},{kind:'exit',id:'0',at:'1'}]])
    assert.throws(()=>simulateCampaign(annual,events));
});
test('same-tick rotation and split deposits cannot generate rounding profit',()=>{
  const input={budgetRaw:'10',durationTicks:'5',fullTermRateNum:'1',fullTermRateDen:'2',principalCapRaw:'20'};
  const a=simulateCampaign(input,[{kind:'open',id:'0',amount:'20',at:'0'},{kind:'exit',id:'0',at:'2'}]);
  const b=simulateCampaign(input,[{kind:'open',id:'0',amount:'7',at:'0'},{kind:'open',id:'1',amount:'13',at:'0'},
    {kind:'exit',id:'0',at:'2'},{kind:'exit',id:'1',at:'2'}]);
  assert.ok(b.trace.at(-1).paid<=a.trace.at(-1).paid);
  const c=simulateCampaign(input,[{kind:'open',id:'0',amount:'20',at:'1'},{kind:'exit',id:'0',at:'1'}]);
  assert.equal(c.trace.at(-1).paid,0n);
});
test('budget inputs reject zero, unsafe numbers and u64 overflow',()=>{
  for(const patch of [{budgetRaw:'0'},{durationTicks:'0'},{fullTermRateNum:'0'},{fullTermRateDen:'0'},
    {principalCapRaw:164000000},{budgetRaw:'18446744073709551616'}])
    assert.throws(()=>budgetPolicy({...annual,...patch}));
});
test('bounded repeated rotations across all small durations and rate profiles',()=>{
  let count=0;
  for(let D=1;D<=8;D++)for(let n=1;n<=4;n++)for(let d=1;d<=4;d++){
    const B=12n,C=B*BigInt(d)/BigInt(n);
    const input={budgetRaw:String(B),durationTicks:String(D),fullTermRateNum:String(n),fullTermRateDen:String(d),principalCapRaw:String(C)};
    for(let stride=1;stride<=D;stride++){
      const events=[];let id=0;
      for(let t=0;t<D;t+=stride){
        events.push({kind:'open',id:String(id),amount:String(C),at:String(t)},
          {kind:'exit',id:String(id++),at:String(Math.min(t+stride,D))});
      }
      const r=simulateCampaign(input,events);
      assert.ok(r.trace.at(-1).paid<=B);count++;
    }
  }
  assert.equal(count,576);
});
