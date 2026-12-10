import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {AssetError} from './observe-thus.mjs';
import {captureVacancy,verifyVacancy} from './v2-vacancy.mjs';
const dest=process.argv[2];if(!dest||process.argv.length!==3)throw new Error('fresh evidence directory required');
mkdirSync(dest,{mode:0o700});
const write=(name,value)=>writeFileSync(join(dest,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
try{
  const raw=await captureVacancy();write('raw-vacancy.json',raw);
  const report=verifyVacancy(raw);write('vacancy-report.json',report);
  console.log('V2 proposed address:',report.proposedProgramId,'finalized context:',report.contextSlot);
  for(const [role,t] of Object.entries(report.addresses))console.log(role,t.address,report.states[role].state);
  if(!report.vacancyPolicyMatched)throw new AssetError('vacancy blocked: '+report.blockers.join('; '));
  console.log('V2 vacancy policy matched; role/possession, dates, independent review and deployment approval remain unverified.');
}catch(e){
  const reason=e instanceof AssetError?e.message:'public vacancy observation could not be completed';
  write('observation-error.json',{scope:'unsigned failed vacancy observation',reason,mainnetDeploymentApproved:false});
  console.error(reason);process.exitCode=1;
}
