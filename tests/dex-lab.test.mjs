import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quoteSwap,quoteRedemption,U64_MAX} from '../src/lib/dex-lab.mjs';
const swap=(...a)=>quoteSwap(...a.map(String)),redeem=(...a)=>quoteRedemption(...a.map(String));
test('exact quote, ceiling fee, floor output and minimum output',()=>{
  assert.deepEqual(swap(1000,2000,100,30,180),{ok:true,scope:'hypothetical constant-product pool',fee:'1',net:'99',output:'180',reserveX:'1100',reserveY:'1820',kBefore:'2000000',kAfter:'2002000'});
  assert.equal(swap(1000,2000,100,30,181).ok,false);
  for(const a of [[0,2,1,0,0],[1,0,1,0,0],[1,2,0,0,0],[10,100,1,10001,0],[10,100,1,10000,0],[100,1,1,0,0],[U64_MAX,2,1,0,0]])assert.equal(swap(...a).ok,false);
});
test('bounded exhaustive small-integer swaps preserve reserves and round-trip cannot extract extra units',()=>{
  let accepted=0,rejected=0;
  for(let x=1;x<=20;x++)for(let y=1;y<=20;y++)for(let gross=1;gross<=15;gross++)for(const bps of [0,1,30,100,500,9999,10000]){
    const q=swap(x,y,gross,bps,0);
    if(!q.ok){rejected++;continue;}accepted++;
    const [f,n,o,a,b]=[q.fee,q.net,q.output,q.reserveX,q.reserveY].map(BigInt);
    assert.equal(f+n,BigInt(gross));
    assert.ok(f*10000n>=BigInt(gross*bps)&&f*10000n<BigInt(gross*bps)+10000n);
    assert.ok(o>0n&&o<BigInt(y));
    assert.ok(o*(BigInt(x)+n)<=BigInt(y)*n&&(o+1n)*(BigInt(x)+n)>BigInt(y)*n);
    assert.ok(a*b>=BigInt(x*y));
    const reverse=swap(b,a,o,bps,0);
    if(reverse.ok)assert.ok(BigInt(reverse.output)<=BigInt(gross));
  }
  assert.ok(accepted>1000&&rejected>1000);
});
test('u64 boundary uses exact arithmetic, not JavaScript floating point',()=>{
  const q=swap(U64_MAX-1n,U64_MAX,1,0,1);
  assert.equal(q.ok,true);assert.equal(q.reserveX,String(U64_MAX));assert.equal(q.output,'1');
  for(const bad of ['-1','1.2','1e3','',String(U64_MAX+1n),'9'.repeat(21)])assert.throws(()=>quoteSwap(bad,'1','1','0','0'));
});
test('proportional redemption bounded by reserves; full redemption returns all units',()=>{
  assert.deepEqual(redeem(1001,2001,3,10),{ok:true,scope:'hypothetical constant-product pool',amountX:'300',amountY:'600',reserveX:'701',reserveY:'1401',remainingShares:'7'});
  const full=redeem(U64_MAX,U64_MAX,10,10);assert.equal(full.amountX,String(U64_MAX));assert.equal(full.reserveY,'0');assert.equal(full.remainingShares,'0');
  for(const [s,t] of [[0,10],[11,10],[1,0]])assert.equal(redeem(10,20,s,t).ok,false);
  for(let total=1;total<25;total++)for(let s=1;s<=total;s++){const r=redeem(1001,2001,s,total);assert.ok(BigInt(r.amountX)<=1001n&&BigInt(r.amountY)<=2001n);}
});
