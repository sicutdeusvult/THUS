import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initial,plan,reward,encodeFarm,decodeFarm,encodePosition,decodePosition} from './account-state.mjs';
const a=Buffer.alloc(32,1),b=Buffer.alloc(32,2),MAX=(1n<<64n)-1n;
const terms={farmId:0n,startSlot:10n,endSlot:20n,rateNum:1n,rateDen:100n};
const act=(kind,slot,extra={})=>({kind,slot,owner:a,signed:true,...extra});
const funded=()=>plan(initial(terms),act('fund',10n,{amount:30n})).farm;
test('exact canonical account bytes and rejection',()=>{
 const f=funded(),p=plan(f,act('deposit',10n,{id:0n,amount:100n})).position;
 assert.deepEqual(decodeFarm(encodeFarm(f)),f);assert.deepEqual(decodePosition(encodePosition(p)),p);
 assert.throws(()=>decodeFarm(Buffer.alloc(88)));const bad=encodePosition(p);bad[80]=1;assert.throws(()=>decodePosition(bad));
});
test('multi-position early and late exit, tombstone, exhausted free rewards',()=>{
 const x=plan(funded(),act('deposit',10n,{id:0n,amount:100n}));
 const y=plan(x.farm,act('deposit',10n,{id:1n,amount:200n,owner:b}));
 assert.equal(y.farm.free,0n);
 const e=plan(y.farm,act('exit',15n,{id:0n}),x.position);
 assert.deepEqual(e.transfers.map(t=>t.amount),[100n,5n]);assert.equal(e.farm.free,5n);assert.equal(e.farm.reserved,20n);
 assert.throws(()=>plan(e.farm,act('exit',15n,{id:0n}),e.position));
 const z=plan(e.farm,act('exit',25n,{id:1n,owner:b}),y.position);
 assert.deepEqual(z.transfers.map(t=>t.amount),[200n,20n]);assert.equal(z.farm.principal,0n);assert.equal(z.farm.reserved,0n);
});
test('authorization, monotone ids, immutable terms and capacity',()=>{
 const f=funded(),x=plan(f,act('deposit',10n,{id:0n,amount:100n}));
 assert.throws(()=>plan(f,act('deposit',10n,{id:0n,amount:1000n})));
 assert.throws(()=>plan(x.farm,act('deposit',10n,{id:0n,amount:1n})));
 assert.throws(()=>plan(x.farm,act('exit',11n,{id:0n,owner:b}),x.position));
 assert.throws(()=>plan(x.farm,act('exit',11n,{id:0n,signed:false}),x.position));
 assert.throws(()=>plan(x.farm,act('exit',9n,{id:0n}),x.position));
 assert.throws(()=>plan(x.farm,act('exit',11n,{id:0n}),{...x.position,reserved:9n}));
 assert.deepEqual(Object.fromEntries(Object.keys(terms).map(k=>[k,x.farm[k]])),terms);
});
test('wide arithmetic and checked overflow',()=>{
 assert.equal(reward(initial({...terms,endSlot:MAX,rateNum:MAX,rateDen:MAX}),1n,10n,MAX),MAX-10n);
 assert.throws(()=>reward(initial({...terms,endSlot:MAX,rateNum:MAX,rateDen:1n}),MAX,10n,MAX));
 assert.throws(()=>plan(plan(initial(terms),act('fund',10n,{amount:MAX})).farm,act('fund',10n,{amount:1n})));
 assert.equal(reward(initial(terms),99n,10n,11n),0n);
});
