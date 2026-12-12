// Public, read-only preflight. No wallet access or compilation.
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {AssetError} from './observe-thus.mjs';
import {readV2Baseline} from './bind-v2-draft.mjs';
import {captureReleaseClock,inspectReleaseClock} from './v2-release-clock.mjs';
const dest=process.argv[2];if(!dest||process.argv.length!==3)throw new Error('fresh evidence directory required');
mkdirSync(dest,{mode:0o700});
const write=(name,value)=>{
  const data=Buffer.from(JSON.stringify(value,null,2)+'\n');
  writeFileSync(join(dest,name),data,{flag:'wx'});
  return createHash('sha256').update(data).digest('hex');
};
try{
  readV2Baseline(); // refuse changed application/dependency baseline
  const terms=JSON.parse(readFileSync(new URL('./v2-review-terms.json',import.meta.url)));
  const raw=await captureReleaseClock();
  const rawSha256=write('raw-release-clock.json',raw);
  const report=await inspectReleaseClock(terms,raw);
  write('release-clock-report.json',{...report,rawObservationFileSha256:rawSha256});
  console.log('V2 single finalized batch:',report.contextSlot,'11 accounts; exact THUS, Token, treasury and vacancy policy matched');
  console.log('Finalized Clock Unix timestamp:',report.clock.unixTimestamp,'UTC',new Date(report.clock.unixTimestamp*1000).toISOString());
  console.log('Clock minus capture seconds:',report.clock.clockMinusCaptureSeconds,'raw Clock SHA-256:',report.clock.rawSha256);
  console.log('Fixed treasury ATA:',report.treasury.treasuryTokenAccount,'layout matched; raw SHA-256:',report.treasury.rawSha256);
  console.log('Automatic activation policy:',JSON.stringify(report.terms),'not deployment approval');
  console.log('Program key role, unspent reserve, production binary, independent review and deployment approvals remain outstanding.');
}catch(e){
  const reason=e instanceof AssetError?e.message:'combined public preflight could not be completed';
  write('observation-error.json',{scope:'unsigned failed observation',reason,mainnetDeploymentApproved:false,fundingApproved:false});
  console.error(reason);process.exitCode=1;
}
