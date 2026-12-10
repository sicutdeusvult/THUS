// Explicit operator invocation only, never called by CI or the launchpad.
import {readFileSync} from 'node:fs';
import {candidateConfig,inspectCandidate,readOnlyFetch,PreflightError} from './preflight.mjs';
import {makeRpc} from '../../server/chain/rpc.mjs';
try{
  if(process.argv.length!==3)throw new PreflightError('provide an explicit reviewed candidate JSON file');
  const data=readFileSync(process.argv[2]);
  if(data.length>64*1024)throw new PreflightError('candidate file too large');
  const input=JSON.parse(data.toString('utf8'));
  candidateConfig(input); // validate before configuring any network transport
  let endpoint;
  try{endpoint=new URL(process.env.THUS_FARM_READONLY_RPC_URL||'');}catch{throw new PreflightError('explicit HTTPS read-only RPC endpoint required');}
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)throw new PreflightError('explicit HTTPS read-only RPC endpoint required');
  const {connection}=makeRpc({urls:[endpoint.href],timeoutMs:10000,fetchImpl:readOnlyFetch(fetch)});
  console.log(JSON.stringify(await inspectCandidate(connection,input),null,2));
}catch(e){
  // Never emit an RPC endpoint, supplied JSON, stack trace or credentials.
  console.error(e instanceof PreflightError?e.message:'candidate could not be inspected');
  process.exitCode=1;
}
