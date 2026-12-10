// THUS-first release candidate preparation only. No signing, writes,
// RPC calls or deployment. Deliberately do not choose economic inputs.
import {readFileSync} from 'node:fs';
import {candidateConfig,PreflightError} from './preflight.mjs';
import {verifyObservation} from './bind-source.mjs';
const selected=JSON.parse(readFileSync(new URL('./thus-observed-asset.json',import.meta.url)));
const need=(ok,msg)=>{if(!ok)throw new PreflightError(msg);};
const samePin=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(b).every(k=>a[k]===b[k]);
export function thusCandidate(input){
  const p=candidateConfig(input),c=p.config;
  need(c.mint===selected.mint.address&&c.decimals===selected.mint.decimals,'first release must use the selected THUS mint and decimals');
  need(samePin(c.tokenProgramPin,selected.observedTokenProgramPin),'first release Token executable pin differs from historical observation');
  // Exact live supply is still checked by inspectCandidate. This only
  // prevents binding an increased or otherwise unobserved upper bound.
  need(BigInt(c.expectedSupplyRaw)<=BigInt(selected.mint.supplyRaw),'THUS supply ceiling exceeds historical immutable-mint observation');
  return p;
}
export function thusObservation(input,obs){
  thusCandidate(input);
  return verifyObservation(input,obs);
}
