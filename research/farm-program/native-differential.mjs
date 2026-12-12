import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {encodeFarm,encodePosition,decodeFarm,decodePosition} from './account-state.mjs';
const binary=process.env.THUS_FARM_RUST;
assert.ok(binary,'mandatory compiled native Rust planner path');
const sha=b=>createHash('sha256').update(b).digest('hex');
export const rustEvidence={binarySha256:sha(readFileSync(binary)),
  sourceSha256:sha(readFileSync(new URL('native-plan.rs',import.meta.url)))};
export function compareNative(f,action,p,next,failure){
  const hex=b=>b.toString('hex');
  const args=[hex(encodeFarm(f)),p===null?'-':hex(encodePosition(p)),hex(action.owner),
    action.signed?'1':'0',String(action.slot),action.kind,String(action.id??0n),String(action.amount??0n)];
  const r=spawnSync(binary,args,{encoding:'utf8',timeout:5000,maxBuffer:16384});
  assert.ifError(r.error);assert.equal(r.signal,null);assert.equal(r.stderr,'');
  if(failure){
    assert.equal(r.status,1,'Rust must reject same input');
    assert.equal(r.stdout,'reject\n');return;
  }
  assert.equal(r.status,0,'Rust unexpectedly rejected accepted transition');
  const lines=r.stdout.trimEnd().split('\n');
  assert.equal(lines[0],hex(encodeFarm(next.farm)));
  assert.equal(lines[1],next.position===null?'-':hex(encodePosition(next.position)));
  assert.deepEqual(decodeFarm(Buffer.from(lines[0],'hex')),next.farm);
  if(next.position!==null)assert.deepEqual(decodePosition(Buffer.from(lines[1],'hex')),next.position);
  assert.deepEqual(lines.slice(2),next.transfers.map(t=>t.from+':'+t.to+':'+t.amount));
}
