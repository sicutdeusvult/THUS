import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Keypair} from '@solana/web3.js';
import {thusCandidate} from './thus-first-profile.mjs';
const template=JSON.parse(readFileSync(new URL('./thus-candidate.template.json',import.meta.url)));
const hist=JSON.parse(readFileSync(new URL('./thus-observed-asset.json',import.meta.url)));
const expansion=JSON.parse(readFileSync(new URL('./expansion-observed-assets.json',import.meta.url)));
const pk=n=>Keypair.fromSeed(Buffer.alloc(32,n)).publicKey.toBase58();
const completed=()=>({...template,programId:pk(25),farmId:'17',startSlot:'500000000',endSlot:'500010000',
  rateNum:'1',rateDen:'1000000',plannedRewardBudgetRaw:'1000000000',minimumLeadSlots:'1000'});
test('THUS template preserves observed public identity but leaves all decisions incomplete',()=>{
  assert.equal(template.mint,hist.mint.address);assert.equal(template.decimals,6);
  assert.equal(template.expectedSupplyRaw,hist.mint.supplyRaw);
  assert.deepEqual(template.tokenProgramPin,hist.observedTokenProgramPin);
  for(const k of ['programId','farmId','startSlot','endSlot','rateNum','rateDen','plannedRewardBudgetRaw','minimumLeadSlots'])assert.equal(template[k],null);
  assert.throws(()=>thusCandidate(template),/explicit canonical address required/);
  assert.equal(expansion.firstReleaseAsset,'THUS');assert.equal(expansion.mainnetDeploymentApproved,false);
});
test('completed synthetic terms can be checked against THUS identity without approving them',()=>{
  const c=completed();const r=thusCandidate(c);assert.equal(r.config.mint,hist.mint.address);
  assert.equal(r.config.programId,c.programId);assert.equal(new Set(Object.values(r.addresses)).size,Object.keys(r.addresses).length);
});
test('optional assets remain separate, even when mint policy matched',()=>{
  for(const a of expansion.assets.filter(x=>['JUP','MET','JTO'].includes(x.symbol))){
    const c={...completed(),mint:a.mint,decimals:a.decimals,expectedSupplyRaw:a.supplyRaw};
    assert.throws(()=>thusCandidate(c),/selected THUS mint/);
  }
});
test('dependency drift, changed decimals and increased supply reject',()=>{
  for(const c of [{...completed(),decimals:9},
    {...completed(),expectedSupplyRaw:String(BigInt(hist.mint.supplyRaw)+1n)},
    {...completed(),tokenProgramPin:{...template.tokenProgramPin,rawSha256:'0'.repeat(64)}}])
    assert.throws(()=>thusCandidate(c));
});
test('a lower supply can be proposed, but requires fresh exact observation separately',()=>{
  const c={...completed(),expectedSupplyRaw:String(BigInt(hist.mint.supplyRaw)-1n)};
  assert.equal(thusCandidate(c).config.expectedSupplyRaw,c.expectedSupplyRaw);
});
