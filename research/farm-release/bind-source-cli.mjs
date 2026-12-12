// Offline, source-only. Inputs must be explicit public JSON files.
// Does not select a mint or write into an existing directory.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {bindSource,readBaseline} from './bind-source.mjs';
import {PreflightError} from './preflight.mjs';
try{
  if(process.argv.length!==5)throw new PreflightError('provide candidate JSON, matching read-only observation JSON, and a fresh output directory');
  const read=p=>{const b=readFileSync(p);if(b.length>128*1024)throw new PreflightError('input too large');return JSON.parse(b.toString('utf8'));};
  const output=bindSource(read(process.argv[2]),read(process.argv[3]),readBaseline(new URL('../',import.meta.url)));
  const dest=resolve(process.argv[4]);
  mkdirSync(dest,{mode:0o700});
  for(const [name,content] of Object.entries(output.sources))writeFileSync(join(dest,name),content,{flag:'wx'});
  writeFileSync(join(dest,'source-binding.json'),JSON.stringify(output.manifest,null,2)+'\n',{flag:'wx'});
  console.log('Source review draft written; production compilation and deployment not approved.');
}catch(e){console.error(e instanceof PreflightError?e.message:'source draft could not be generated');process.exitCode=1;}
