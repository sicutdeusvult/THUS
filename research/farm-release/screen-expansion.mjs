// Read-only optional asset expansion inventory. Not a program allowlist,
// production build, yield recommendation, signing or deployment tool.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {decodeLegacyMint,readFinalizedProgram,TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {LOADER_FINAL,LOADER_UPGRADEABLE,PROGRAM_DATA_HEAD} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {RPC,tokenProgramData} from './observe-thus.mjs';

export const ASSETS=JSON.parse(readFileSync(new URL('./expansion-candidates.json',import.meta.url)));
export const HISTORICAL=JSON.parse(readFileSync(new URL('./thus-observed-asset.json',import.meta.url)));
const MAX_BYTES=16*1024*1024,MAX_CODE=10*1024*1024;
const sha=b=>createHash('sha256').update(b).digest('hex');
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const key=s=>{need(typeof s==='string'&&new PublicKey(s).toBase58()===s,'invalid public key');return s;};
const selected=ASSETS.assets.filter(a=>a.mint!==null);
export const ADDRESSES=[...selected.map(a=>a.mint),TOKEN_LEGACY,tokenProgramData()];
need(ASSETS.schema===1&&ASSETS.mainnetDeploymentApproved===false&&ASSETS.fundingApproved===false&&
  ASSETS.assets.length===6&&selected.length===5&&selected[0].symbol==='THUS'&&
  selected[0].mint===HISTORICAL.mint.address&&ASSETS.assets.filter(a=>a.selectedForFirstRelease).length===1&&
  selected[0].selectedForFirstRelease===true&&new Set(ADDRESSES.map(key)).size===ADDRESSES.length,
  'unexpected expansion identity manifest');
function decodeAccount(v){
  if(v===null)return null;
  need(v&&typeof v.executable==='boolean'&&uint(v.lamports)&&v.lamports>0&&
    Array.isArray(v.data)&&v.data.length===2&&v.data[1]==='base64'&&typeof v.data[0]==='string'&&
    v.data[0].length<=MAX_BYTES,'invalid RPC account');
  const data=Buffer.from(v.data[0],'base64');
  need(data.toString('base64')===v.data[0]&&data.length<=MAX_CODE+PROGRAM_DATA_HEAD&&
    (v.space===undefined||v.space===data.length),'account encoding/size differs');
  return {owner:new PublicKey(key(v.owner)),lamports:v.lamports,executable:v.executable,data};
}
function project(v){
  const a=decodeAccount(v);
  return a===null?null:{owner:a.owner.toBase58(),lamports:a.lamports,executable:a.executable,
    data:[a.data.toString('base64'),'base64'],space:a.data.length};
}
// The optional pin argument exists only to exercise synthetic loader
// fixtures in tests. The CLI always uses the committed historical pin.
export async function inspectExpansion(o,pin=HISTORICAL.observedTokenProgramPin){
  need(o?.schema===1&&o.rpcEndpoint===RPC&&o.commitment==='finalized'&&
    typeof o.observedAt==='string'&&Number.isFinite(Date.parse(o.observedAt)),'unexpected observation scope');
  need(o.genesisBefore===GENESIS.mainnet&&o.genesisAfter===GENESIS.mainnet,'mainnet genesis differs');
  const first=o.firstFinalizedSlot,slot=o.batch?.context?.slot,last=o.lastFinalizedSlot;
  need([first,slot,last].every(uint)&&first<=slot&&slot<=last&&last-slot<=150,
    'finalized context missing, stale or regressed');
  need(Array.isArray(o.addresses)&&o.addresses.length===ADDRESSES.length&&
    ADDRESSES.every((a,i)=>a===o.addresses[i]),'unexpected mint/loader batch addresses');
  need(Array.isArray(o.batch.value)&&o.batch.value.length===ADDRESSES.length,'incomplete account batch');
  const acc=new Map(ADDRESSES.map((a,i)=>[a,decodeAccount(o.batch.value[i])]));
  const snapshot={
    async getAccountInfoAndContext(k,opts){
      need(opts.commitment==='finalized'&&opts.minContextSlot<=slot&&acc.has(k.toBase58()),'snapshot query out of scope');
      return {context:{slot},value:acc.get(k.toBase58())};
    },
    async getMultipleAccountsInfoAndContext(ks,opts){
      need(opts.commitment==='finalized'&&opts.minContextSlot<=slot&&ks.every(k=>acc.has(k.toBase58())),'snapshot query out of scope');
      return {context:{slot},value:ks.map(k=>acc.get(k.toBase58()))};
    }
  };
  const token=await readFinalizedProgram(snapshot,TOKEN_LEGACY,first);
  for(const k of ['loader','programData','deploymentSlot','authority','rawSha256','rawBytes'])
    need(token[k]===pin[k],'legacy Token dependency differs from THUS observation: '+k);
  need(token.authority===null,'legacy Token dependency upgrade authority present');
  const raw=token.loader===LOADER_FINAL?acc.get(TOKEN_LEGACY).data:acc.get(token.programData).data.subarray(PROGRAM_DATA_HEAD);
  need(raw.subarray(0,4).equals(Buffer.from([127,69,76,70]))&&sha(raw)===token.rawSha256&&raw.length===token.rawBytes,
    'legacy Token raw ELF differs');
  const assets=ASSETS.assets.map(a=>{
    const row={...a,productionApproved:false,independentReviewComplete:false,productionExecutableVerified:false};
    if(a.kind==='bridged-unselected')return {...row,status:'requires-bridge-review',blockers:['no reviewed ZEC representation selected','bridge backing/redemption and issuance authority outside current model']};
    const info=acc.get(a.mint);
    let mint;
    try{mint=decodeLegacyMint(info,a.mint,slot);}
    catch{return {...row,status:'unsupported-mint',blockers:['missing or incompatible legacy SPL mint layout/owner']};}
    const observed={...mint,rawBytes:info.data.length,rawSha256:sha(info.data)};
    if(a.kind==='native-sol')return {...row,observed,status:'requires-native-sol-model',
      blockers:['native lamports/rent reserve/SyncNative/close semantics excluded by ordinary vault model']};
    const blockers=[];
    if(mint.mintAuthority!==null)blockers.push('mint authority present');
    if(mint.freezeAuthority!==null)blockers.push('freeze authority present');
    if(BigInt(mint.supply)===0n)blockers.push('mint supply zero');
    if(a.symbol==='THUS'){
      if(mint.decimals!==HISTORICAL.mint.decimals)blockers.push('THUS decimals differ');
      // Immutable mint authority means legitimate burns may reduce
      // supply; a changed supply must be freshly bound, not guessed.
      if(BigInt(mint.supply)>BigInt(HISTORICAL.mint.supplyRaw))blockers.push('THUS supply increased since immutable-mint observation');
    }
    return {...row,observed,status:blockers.length?'asset-policy-blocked':'ordinary-mint-policy-matched',blockers};
  });
  const primary=assets.find(a=>a.symbol==='THUS');
  need(primary.status==='ordinary-mint-policy-matched','selected THUS asset no longer matches policy');
  return {schema:1,scope:'unsigned read-only expansion eligibility observations; no production authorization or universal correctness',
    observedAt:o.observedAt,genesis:GENESIS.mainnet,firstFinalizedSlot:first,contextSlot:slot,lastFinalizedSlot:last,
    observedTokenProgramPin:Object.fromEntries(Object.keys(HISTORICAL.observedTokenProgramPin).map(k=>[k,token[k]])),
    matchesHistoricalTokenPin:true,tokenPinIndependentlyReviewed:false,assets,
    firstReleaseAsset:'THUS',mainnetDeploymentApproved:false,fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false};
}
async function boundedJSON(fetchImpl,body){
  let r;
  try{r=await fetchImpl(RPC,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'content-type':'application/json'},body:JSON.stringify(body)});}
  catch{throw new Error('public RPC transport unavailable');}
  need(r.ok,'public RPC HTTP '+r.status);
  const length=r.headers.get('content-length');
  need(length===null||uint(Number(length))&&Number(length)<=MAX_BYTES,'RPC response too large');
  need(r.body,'empty RPC body');
  const reader=r.body.getReader(),chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
    if(total>MAX_BYTES){await reader.cancel();throw new Error('RPC response too large');}chunks.push(Buffer.from(value));}}
  finally{reader.releaseLock();}
  let j;try{j=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('invalid RPC JSON');}
  need(j?.jsonrpc==='2.0'&&j.id===body.id&&!j.error&&Object.hasOwn(j,'result'),'RPC method failed or malformed result');
  return j.result;
}
export async function captureExpansion(fetchImpl=globalThis.fetch){
  let id=0;
  const rpc=(method,params)=>{
    need(['getGenesisHash','getSlot','getMultipleAccounts'].includes(method),'RPC method not allowed');
    return boundedJSON(fetchImpl,{jsonrpc:'2.0',id:++id,method,params});
  };
  const genesisBefore=await rpc('getGenesisHash',[]);
  need(genesisBefore===GENESIS.mainnet,'mainnet genesis differs');
  const first=await rpc('getSlot',[{commitment:'finalized'}]);
  need(uint(first),'invalid first finalized slot');
  const batch=await rpc('getMultipleAccounts',[ADDRESSES,{encoding:'base64',commitment:'finalized',minContextSlot:first}]);
  need(uint(batch?.context?.slot)&&batch.context.slot>=first&&Array.isArray(batch.value)&&batch.value.length===ADDRESSES.length,'incomplete finalized batch');
  const last=await rpc('getSlot',[{commitment:'finalized'}]);
  const genesisAfter=await rpc('getGenesisHash',[]);
  return {schema:1,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date().toISOString(),
    genesisBefore,genesisAfter,firstFinalizedSlot:first,lastFinalizedSlot:last,addresses:ADDRESSES,
    batch:{context:{slot:batch.context.slot},value:batch.value.map(project)}};
}
