// Offline, source-only review package. Never builds or signs.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {AssetError} from './observe-thus.mjs';
import {bindV2Draft} from './bind-v2-draft.mjs';
try{
  if(process.argv.length!==6)throw new AssetError('provide review terms, raw asset, raw vacancy and a new review directory');
  const read=p=>{const b=readFileSync(p);if(b.length>32*1024*1024)throw new AssetError('input too large');
    return {json:JSON.parse(b.toString('utf8')),sha256:createHash('sha256').update(b).digest('hex')};};
  const [terms,asset,vacancy]=process.argv.slice(2,5).map(read);
  const draft=await bindV2Draft(terms.json,asset.json,vacancy.json);
  const dest=resolve(process.argv[5]);mkdirSync(dest,{mode:0o700});
  for(const [name,source] of Object.entries(draft.sources))writeFileSync(join(dest,name),source,{flag:'wx'});
  writeFileSync(join(dest,'source-binding.json'),JSON.stringify({...draft.manifest,rawInputFileSha256:{
    terms:terms.sha256,asset:asset.sha256,vacancy:vacancy.sha256}},null,2)+'\n',{flag:'wx'});
  console.log('V2 production identity-bound source review draft; eight files including terminal recovery; compilation and deployment not approved.');
}catch(e){console.error(e instanceof AssetError?e.message:'V2 review draft could not be generated');process.exitCode=1;}
