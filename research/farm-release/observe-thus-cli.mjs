// Explicit CI public-input-only observer. No credential lookup.
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {AssetError,captureAsset,verifyAssetObservation,ORIGIN,RPC} from './observe-thus.mjs';
const dest=process.argv[2];
if(!dest||process.argv.length!==3)throw new Error('fresh evidence directory required');
mkdirSync(dest,{mode:0o700});
const write=(name,value)=>writeFileSync(join(dest,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
try{
  const s=JSON.parse(readFileSync(new URL('./asset-selection.json',import.meta.url)));
  if(s.asset!=='existing THUS platform token'||s.cluster!=='mainnet'||s.launchpadOrigin!==ORIGIN||
    s.rpcEndpoint!==RPC||s.mint!==null||s.programId!==null||s.productionTerms!==null||
    ['mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'].some(k=>s[k]!==false))
    throw new AssetError('asset selection record differs');
  const raw=await captureAsset();
  write('raw-observation.json',raw);
  const report=await verifyAssetObservation(raw);
  write('asset-report.json',report);
  console.log('THUS public mint:',report.mint.mint);
  console.log('Observed legacy SPL decimals:',report.mint.decimals,'raw supply:',report.mint.supply);
  console.log('Observed token program raw SHA-256:',report.observedTokenProgramPin.rawSha256);
  if(!report.assetPolicyMatched)throw new AssetError('asset policy blocked: '+report.blockers.join('; '));
  console.log('Read-only asset policy matched; independent dependency review and production terms still required.');
}catch(e){
  const reason=e instanceof AssetError?e.message:'public observation could not be completed';
  write('observation-error.json',{scope:'unsigned failed observation',reason,mainnetDeploymentApproved:false});
  console.error(reason);process.exitCode=1;
}
