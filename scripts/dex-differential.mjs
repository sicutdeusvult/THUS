// Compare browser arithmetic with the compiled Lean reference, not a deployed DEX program.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {quoteSwap,quoteRedemption,U64_MAX} from '../src/lib/dex-lab.mjs';
const bin='research/solanalib/.lake/build/bin/thus-dex';
assert.ok(fs.existsSync(bin),'build thus-dex first');
const cases=[];
function compare(command,args){
  args=args.map(String);
  const expected=(command==='quote'?quoteSwap:quoteRedemption)(...args);
  const r=spawnSync(bin,[command,...args],{encoding:'utf8',timeout:10000});
  if(r.error)throw r.error;
  assert.equal(r.status,expected.ok?0:1,r.stderr+'\n'+r.stdout);
  const observed=JSON.parse(r.stdout);
  assert.deepEqual(observed,expected);
  cases.push({command,args,expected,observed});
}
for(const a of [[1000,2000,100,30,180],[1000,2000,100,30,181],[U64_MAX-1n,U64_MAX,1,0,1],[U64_MAX,2,1,0,0],[0,2,1,0,0],[2,1,1,0,0],[1,2,1,10000,0],[1,2,1,10001,0]])compare('quote',a);
let seed=20261209;
const next=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
for(let i=0;i<200;i++){
  const a=next(100000)+1,b=next(100000)+1,g=next(100000)+1,f=next(10001);
  const q=quoteSwap(...[a,b,g,f,0].map(String));
  const min=q.ok&&i%3===0?BigInt(q.output)+1n:0n;
  compare('quote',[a,b,g,f,min]);
  if(q.ok&&i%5===0)compare('quote',[q.reserveY,q.reserveX,q.output,f,0]);
}
for(const a of [[1001,2001,3,10],[U64_MAX,U64_MAX,10,10],[10,20,11,10],[10,20,1,0],[10,20,0,10]])compare('redeem',a);
for(let i=0;i<50;i++){const t=next(1000)+1;compare('redeem',[next(100000),next(100000),next(t)+1,t]);}
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
fs.writeFileSync('research/solanalib/dex-differential.json',JSON.stringify({schema:1,scope:'Lean versus browser integer model, not deployed bytecode',nativeSha256:hash(bin),browserSha256:hash('src/lib/dex-lab.mjs'),cases},null,2)+'\n');
console.log('DEX: '+cases.length+' native Lean / browser BigInt differential fixtures passed.');
