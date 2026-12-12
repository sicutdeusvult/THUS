// Cross-check the versioned byte-state/transfer planner against the existing
// native Lean / Python differential corpus. The preceding CI step builds,
// kernel-replays, audits and compares the native ledger before emitting it.
// This is sampled local accounting correspondence, NOT program execution.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {initial,plan,encodeFarm,decodeFarm,encodePosition,decodePosition} from './account-state.mjs';

import {compareNative,rustEvidence} from './native-differential.mjs';

const ledgerDir=new URL('../solanalib/',import.meta.url);
const file=name=>new URL(name,ledgerDir);
const bytes=name=>readFileSync(file(name));
const hash=b=>createHash('sha256').update(b).digest('hex');
const corpusBytes=bytes('farm-ledger-differential.json');
const corpus=JSON.parse(corpusBytes);
assert.equal(corpus.schema,1);
assert.equal(corpus.scope,'Lean versus independent Python accounting oracle; not SPL execution');
assert.equal(corpus.nativeSha256,hash(bytes('.lake/build/bin/thus-farm-ledger')));
assert.equal(corpus.oracleSha256,hash(bytes('farm-ledger-differential.py')));
assert.equal(corpus.cases.length,192,'existing reviewed corpus extent');
const key=id=>{const b=Buffer.alloc(32);b.writeBigUInt64LE(id);return b};
const str=x=>String(x);
const reports=[];
let accepted=0,rejected=0,transitions=0;
function compare(c,index){
  const [startSlot,endSlot,rateNum,rateDen]=c.terms.map(BigInt);
  const terms={farmId:0n,startSlot,endSlot,rateNum,rateDen};
  let f=initial(terms),book=[],funded=BigInt(c.budget),paid=0n;
  // The Lean initial budget is prefunded. This is a synthetic fixture only.
  if(funded>0n){
    const action={kind:'fund',owner:key(0n),signed:true,slot:startSlot,amount:funded};
    const n=plan(f,action);compareNative(f,action,null,n,null);f=n.farm;
  }
  f=decodeFarm(encodeFarm(f));
  const snapshot=()=>{
    const live=book.filter(p=>!p.closed);
    const principal=live.reduce((a,p)=>a+p.principal,0n);
    const reserved=live.reduce((a,p)=>a+p.reserved,0n);
    assert.equal(f.principal,principal);
    assert.equal(f.reserved,reserved);
    assert.equal(f.free+f.reserved+paid,funded);
    assert.equal(f.nextId,BigInt(book.length));
    for(const k of Object.keys(terms))assert.equal(f[k],terms[k]);
    return {slot:str(f.slot),principalBalance:str(f.principal),
      rewardBalance:str(f.free+f.reserved),freeRewards:str(f.free),
      reservedRewards:str(f.reserved),principalClaims:str(principal),
      fundedRewards:str(funded),paidRewards:str(paid),nextId:str(f.nextId),
      book:book.map(p=>p.closed?null:{owner:str(p.owner.readBigUInt64LE()),principal:str(p.principal),opened:str(p.opened),reserved:str(p.reserved)})};
  };
  const expected=c.expected;
  assert.equal(expected.schema,'thus-farm-ledger-v1');
  assert.equal(expected.committed,false);
  const trace=[];
  for(const [i,raw] of c.actions.entries()){
    const [kind,...args]=raw.split(':');
    const ns=args.map(BigInt);
    const before=encodeFarm(f),positions=book.map(encodePosition);
    let next,event,newBook=[...book],nextFunded=funded,nextPaid=paid;
    // Only rejection from the candidate's actual transition invocation
    // counts as rejection. Assertions/codec failures outside it fail CI.
    let failure=null, nativeAction=null, nativePosition=null;
    try{
      if(kind==='time'){
        // Clock advancement is an external model operation; the eventual
        // program must read the real Clock sysvar, not caller-provided time.
        if(ns[0]<f.slot)throw new Error('clock rollback');
        next={farm:{...f,slot:ns[0]},position:null,transfers:[]};
      }else if(kind==='fund'){
        nativeAction={kind,owner:key(0n),signed:true,slot:f.slot,amount:ns[0]};next=plan(f,nativeAction);
      }else if(kind==='deposit'){
        nativeAction={kind,owner:key(ns[0]),signed:ns[2]===1n,slot:f.slot,id:f.nextId,amount:ns[1]};next=plan(f,nativeAction);
      }else if(kind==='exit'){
        const p=ns[1]<BigInt(book.length)?book[Number(ns[1])]:null;
        nativeAction={kind,owner:key(ns[0]),signed:ns[2]===1n,slot:f.slot,id:ns[1]};nativePosition=p;next=plan(f,nativeAction,p);
      }else assert.fail('unknown corpus action: '+raw);
    }catch(e){failure=e;}
    // Outside the rejection catch: disagreement, crash or malformed output fails CI.
    if(kind!=='time'){assert.ok(nativeAction);compareNative(f,nativeAction,nativePosition,next,failure);}
    if(failure){
      assert.ok(['fund','time','deposit','exit'].includes(kind));
      assert.equal(expected.ok,false,'unexpected candidate rejection: '+raw+' '+failure);
      assert.equal(expected.failedStep,i,'wrong rejection index');
      assert.equal(expected.reason,'rejected-action');
      assert.deepEqual(encodeFarm(f),before,'rejection mutated farm bytes');
      assert.deepEqual(book.map(encodePosition),positions,'rejection mutated position bytes');
      assert.deepEqual(trace,expected.trace);
      assert.deepEqual(snapshot(),expected.stateBeforeFailure);
      rejected++;reports.push({index,ok:false,failedStep:i,checkedTransitions:trace.length});return;
    }
    if(kind==='time'){
      assert.deepEqual(next.transfers,[]);
      event={kind,slot:str(ns[0])};
    }else if(kind==='fund'){
      assert.deepEqual(next.transfers,[{from:'user',to:'rewards',amount:ns[0]}]);
      nextFunded+=ns[0];event={kind,amount:str(ns[0])};
    }else if(kind==='deposit'){
      const p=decodePosition(encodePosition(next.position));
      assert.equal(p.id,f.nextId);assert.equal(p.closed,false);assert.deepEqual(p.owner,key(ns[0]));
      assert.deepEqual(next.transfers,[{from:'user',to:'principal',amount:ns[1]}]);
      newBook.push(p);
      event={kind,id:str(p.id),owner:str(ns[0]),principal:str(p.principal),reserved:str(p.reserved)};
    }else{
      const p=decodePosition(encodePosition(next.position));
      const old=book[Number(ns[1])];
      assert.deepEqual(p,{...old,closed:true});
      const reward=next.transfers.length===2?next.transfers[1].amount:0n;
      assert.deepEqual(next.transfers,[{from:'principal',to:'user',amount:old.principal},
        ...(reward>0n?[{from:'rewards',to:'user',amount:reward}]:[])]);
      newBook[Number(ns[1])]=p;nextPaid+=reward;
      event={kind,id:str(p.id),owner:str(ns[0]),principal:str(p.principal),reward:str(reward)};
    }
    assert.deepEqual(encodeFarm(f),before,'planner mutated input farm');
    assert.deepEqual(book.map(encodePosition),positions,'planner mutated input positions');
    f=decodeFarm(encodeFarm(next.farm));book=newBook;funded=nextFunded;paid=nextPaid;
    const entry={event,state:snapshot()};
    assert.deepEqual(entry,expected.trace[i],'state or event mismatch at case '+index+' action '+raw);
    trace.push(entry);transitions++;
  }
  assert.equal(expected.ok,true,'candidate accepted rejected trace');
  assert.deepEqual(trace,expected.trace);assert.deepEqual(snapshot(),expected.final);
  accepted++;reports.push({index,ok:true,checkedTransitions:trace.length});
}
for(const [i,c] of corpus.cases.entries())compare(c,i);
assert.equal(accepted+rejected,corpus.cases.length);
assert.ok(accepted>0&&rejected>0&&transitions>0);
const result={schema:1,scope:'Native Lean / Python checked corpus versus local account codec and transfer planner; not Solana program execution',
  nativeSha256:corpus.nativeSha256,corpusSha256:hash(corpusBytes),
  plannerSha256:hash(readFileSync(new URL('account-state.mjs',import.meta.url))),
  comparisonSha256:hash(readFileSync(new URL(import.meta.url))),
  rust:rustEvidence,cases:reports,accepted,rejected,transitions,verifiedOnChainProgram:false};
writeFileSync(file('farm-account-differential.json'),JSON.stringify(result,null,2)+'\n');
console.log('Farm byte-state and native Rust differential:',reports.length,'cases,',accepted,'successful,',rejected,'rejected,',transitions,'accepted transitions checked.');
