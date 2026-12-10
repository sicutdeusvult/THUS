// Explicit first-release profile wrapper. No network or signing.
// Use only after separate fresh read-only preflight observation.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {bindSource,readBaseline} from './bind-source.mjs';
import {thusObservation} from './thus-first-profile.mjs';
import {PreflightError} from './preflight.mjs';
try{
  if(process.argv.length!==5)throw new PreflightError('provide completed THUS candidate JSON, fresh observation JSON and a new review directory');
  const read=p=>{const b=readFileSync(p);if(b.length>128*1024)throw new PreflightError('input too large');return JSON.parse(b.toString('utf8'));};
  const c=read(process.argv[2]),o=read(process.argv[3]);
  thusObservation(c,o);
  const out=bindSource(c,o,readBaseline(new URL('../',import.meta.url)));
  const dest=resolve(process.argv[4]);mkdirSync(dest,{mode:0o700});
  for(const [name,content] of Object.entries(out.sources))writeFileSync(join(dest,name),content,{flag:'wx'});
  writeFileSync(join(dest,'source-binding.json'),JSON.stringify(out.manifest,null,2)+'\n',{flag:'wx'});
  console.log('THUS-only source draft written; production compilation and deployment not approved.');
}catch(e){console.error(e instanceof PreflightError?e.message:'THUS draft could not be generated');process.exitCode=1;}
