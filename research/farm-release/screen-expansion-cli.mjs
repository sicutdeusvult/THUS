// Fixed public endpoint only. No signing or transaction methods.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {captureExpansion,inspectExpansion} from './screen-expansion.mjs';
const dest=process.argv[2];
if(!dest||process.argv.length!==3)throw new Error('fresh evidence directory required');
mkdirSync(dest,{mode:0o700});
const write=(name,value)=>writeFileSync(join(dest,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
try{
  const raw=await captureExpansion();
  write('raw-expansion.json',raw);
  const report=await inspectExpansion(raw);
  write('expansion-report.json',report);
  for(const a of report.assets)console.log(a.symbol,a.status,JSON.stringify(a.observed?{decimals:a.observed.decimals,supply:a.observed.supply,blockers:a.blockers}:a.blockers));
  console.log('Read-only expansion inventory complete; no optional asset is production approved.');
}catch(e){
  // Messages originate only from fixed public transport or validators.
  const reason=String(e?.message||'observation failed').slice(0,300);
  write('observation-error.json',{scope:'unsigned failed observation',reason,mainnetDeploymentApproved:false});
  console.error(reason);process.exitCode=1;
}
