// Read-only evidence discovery for the user-selected existing THUS token.
// No arbitrary endpoints, wallet, signing, transaction building or submission.
// Public observations are unsigned; identity discovery is not approval.
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {readFinalizedProgram,decodeLegacyMint,TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {LOADER_FINAL,LOADER_UPGRADEABLE,PROGRAM_DATA_HEAD} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';

export const ORIGIN='https://thus-pa5p.onrender.com';
export const RPC='https://api.mainnet-beta.solana.com';
const MAX_CODE=10*1024*1024,MAX_JSON=16*1024*1024,MAX_LAG=150;
const sha=b=>createHash('sha256').update(b).digest('hex');
const uint=n=>Number.isSafeInteger(n)&&n>=0;
export class AssetError extends Error {}
const need=(ok,msg)=>{if(!ok)throw new AssetError(msg);};
function key(s){
  try{need(typeof s==='string'&&new PublicKey(s).toBase58()===s,'noncanonical public address');}
  catch{throw new AssetError('noncanonical public address');}
  return s;
}
export function configIdentity(j){
  need(j?.name==='THUS'&&j.mode==='mainnet'&&j.chain?.cluster==='mainnet'&&j.chain.ready===true,
    'launchpad is not reporting ready mainnet THUS');
  return {name:j.name,mode:j.mode,cluster:j.chain.cluster,ready:j.chain.ready,
    platformMint:key(j.chain.platformMint),feeWallet:key(j.chain.feeWallet)};
}
function rowIdentity(j,mint,creator){
  need(Array.isArray(j?.coins)&&uint(j.total)&&j.total===1&&j.coins.length===1,
    'platform mint must resolve to one exact registry entry');
  const r=j.coins[0];
  need(r.mint===mint&&r.platform===true&&r.ticker==='THUS'&&r.mode==='mainnet'&&r.sample===false,
    'registry entry is not the mainnet platform THUS token');
  need(key(r.creator)===creator,'platform token creator differs from the launchpad fee wallet; review required');
  need(typeof r.id==='string'&&r.id.length>0&&r.id.length<=128&&typeof r.name==='string'&&r.name.length<=128,
    'invalid registry identity');
  return {id:r.id,name:r.name,ticker:r.ticker,mint:r.mint,creator:r.creator,mode:r.mode,
    sample:r.sample,platform:r.platform,verified:r.verified===true};
}
const sameConfig=(a,b)=>Object.keys(a).every(k=>a[k]===b[k])&&Object.keys(a).length===Object.keys(b).length;
export function tokenProgramData(){
  return PublicKey.findProgramAddressSync([new PublicKey(TOKEN_LEGACY).toBuffer()],new PublicKey(LOADER_UPGRADEABLE))[0].toBase58();
}
function account(v){
  if(v===null)return null;
  need(v&&typeof v.executable==='boolean'&&uint(v.lamports)&&v.lamports>0&&
    Array.isArray(v.data)&&v.data.length===2&&v.data[1]==='base64'&&typeof v.data[0]==='string'&&v.data[0].length<=MAX_JSON,
    'malformed RPC account');
  const data=Buffer.from(v.data[0],'base64');
  need(data.toString('base64')===v.data[0]&&data.length<=MAX_CODE+PROGRAM_DATA_HEAD,'invalid account encoding or size');
  if(v.space!==undefined)need(uint(v.space)&&v.space===data.length,'account size differs');
  return {owner:new PublicKey(key(v.owner)),lamports:v.lamports,executable:v.executable,data};
}
function publicAccount(v){
  const a=account(v);
  return a===null?null:{owner:a.owner.toBase58(),lamports:a.lamports,executable:a.executable,
    data:[a.data.toString('base64'),'base64'],space:a.data.length};
}
export async function verifyAssetObservation(o){
  need(o?.schema===1&&o.origin===ORIGIN&&o.rpcEndpoint===RPC&&o.commitment==='finalized'&&
    typeof o.observedAt==='string'&&Number.isFinite(Date.parse(o.observedAt)),'invalid observation scope');
  const a=configIdentity(o.configBefore),b=configIdentity(o.configAfter);
  need(sameConfig(a,b),'launchpad platform identity changed during observation');
  const row=rowIdentity(o.registry,a.platformMint,a.feeWallet);
  need(o.genesisBefore===GENESIS.mainnet&&o.genesisAfter===GENESIS.mainnet,'RPC mainnet genesis differs');
  const first=o.firstFinalizedSlot,last=o.lastFinalizedSlot,slot=o.batch?.context?.slot;
  need([first,last,slot].every(uint)&&first<=slot&&slot<=last&&last-slot<=MAX_LAG,
    'finalized account observation stale or regressed');
  const addresses=[a.platformMint,TOKEN_LEGACY,tokenProgramData()];
  need(new Set(addresses).size===3&&Array.isArray(o.addresses)&&
    o.addresses.length===3&&o.addresses.every((x,i)=>x===addresses[i]),'unexpected account identities');
  need(Array.isArray(o.batch.value)&&o.batch.value.length===3,'incomplete finalized account batch');
  const accounts=new Map(addresses.map((k,i)=>[k,account(o.batch.value[i])]));
  let mint;
  try{mint=decodeLegacyMint(accounts.get(a.platformMint),a.platformMint,slot);}
  catch{throw new AssetError('selected THUS mint is missing or not an initialized legacy SPL mint');}
  // Reuse Guard's exact canonical loader validation on the *same* raw
  // finalized account batch. This adapter only selects observed entries;
  // it does not pretend that additional network reads occurred.
  const snapshot={
    async getAccountInfoAndContext(k,opts){
      need(opts.commitment==='finalized'&&opts.minContextSlot<=slot&&accounts.has(k.toBase58()),'snapshot query out of scope');
      return {context:{slot},value:accounts.get(k.toBase58())};
    },
    async getMultipleAccountsInfoAndContext(ks,opts){
      need(opts.commitment==='finalized'&&opts.minContextSlot<=slot&&ks.every(k=>accounts.has(k.toBase58())),'snapshot query out of scope');
      return {context:{slot},value:ks.map(k=>accounts.get(k.toBase58()))};
    }
  };
  let token;
  try{token=await readFinalizedProgram(snapshot,TOKEN_LEGACY,first);}
  catch{throw new AssetError('legacy token executable identity or loader could not be verified');}
  const raw=token.loader===LOADER_FINAL?accounts.get(TOKEN_LEGACY).data:
    accounts.get(token.programData).data.subarray(PROGRAM_DATA_HEAD);
  need(raw.length>=4&&raw.subarray(0,4).equals(Buffer.from([127,69,76,70]))&&
    token.rawBytes===raw.length&&token.rawSha256===sha(raw),'legacy token raw ELF identity differs');
  const blockers=[];
  if(mint.mintAuthority!==null)blockers.push('mint authority present');
  if(mint.freezeAuthority!==null)blockers.push('freeze authority present');
  if(BigInt(mint.supply)===0n)blockers.push('mint supply is zero');
  if(token.authority!==null)blockers.push('token program upgrade authority present');
  return {schema:1,scope:'unsigned read-only RPC-reported asset observation; not authenticated consensus or production approval',
    selectedAsset:'existing THUS platform token',platformRegistry:row,
    genesis:GENESIS.mainnet,firstFinalizedSlot:first,contextSlot:slot,lastFinalizedSlot:last,
    observedAt:o.observedAt,mint:{...mint,rawBytes:82,rawSha256:sha(accounts.get(a.platformMint).data)},
    observedTokenProgramPin:{loader:token.loader,programData:token.programData,deploymentSlot:token.deploymentSlot,
      authority:token.authority,rawSha256:token.rawSha256,rawBytes:token.rawBytes},
    tokenPinIndependentlyReviewed:false,assetPolicyMatched:blockers.length===0,blockers,
    productionProgramId:null,productionTerms:null,productionExecutableVerified:false,independentReviewComplete:false,
    mainnetDeploymentApproved:false,fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false};
}
export async function boundedJSON(fetchImpl,url,init,limit){
  let r;
  try{r=await fetchImpl(url,{...init,redirect:'error',signal:AbortSignal.timeout(20000)});}
  catch{throw new AssetError('public HTTPS transport unavailable or timed out');}
  need(r.ok,'public HTTPS returned HTTP '+r.status);
  const size=r.headers.get('content-length');
  need(size===null||uint(Number(size))&&Number(size)<=limit,'response exceeds size limit');
  need(r.body,'empty HTTPS response');
  const reader=r.body.getReader(),chunks=[];let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>limit){await reader.cancel();throw new AssetError('response exceeds size limit');}
      chunks.push(Buffer.from(value));
    }
  }finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw new AssetError('invalid public JSON response');}
}
export async function captureAsset(fetchImpl=globalThis.fetch){
  const get=path=>boundedJSON(fetchImpl,ORIGIN+path,{method:'GET',headers:{accept:'application/json'}},2*1024*1024);
  let id=0;
  const rpc=async(method,params)=>{
    need(['getGenesisHash','getSlot','getMultipleAccounts'].includes(method),'RPC method not allowed');
    const req=++id;
    const j=await boundedJSON(fetchImpl,RPC,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:req,method,params})},MAX_JSON);
    need(j?.jsonrpc==='2.0'&&j.id===req&&!j.error&&Object.hasOwn(j,'result'),'RPC method failed or malformed result');
    return j.result;
  };
  // Persist only the required public fields from the launchpad, not
  // entire API responses, provider details or unrelated coin records.
  const project=c=>({name:c.name,mode:c.mode,chain:{cluster:c.cluster,ready:c.ready,platformMint:c.platformMint,feeWallet:c.feeWallet}});
  const before=configIdentity(await get('/api/config'));
  const listed=await get('/api/coins?q='+encodeURIComponent(before.platformMint)+'&limit=2');
  const row=rowIdentity(listed,before.platformMint,before.feeWallet);
  const genesisBefore=await rpc('getGenesisHash',[]);
  need(genesisBefore===GENESIS.mainnet,'RPC mainnet genesis differs');
  const first=await rpc('getSlot',[{commitment:'finalized'}]);
  need(uint(first),'invalid first finalized slot');
  const addresses=[before.platformMint,TOKEN_LEGACY,tokenProgramData()];
  const batch=await rpc('getMultipleAccounts',[addresses,{encoding:'base64',commitment:'finalized',minContextSlot:first}]);
  need(uint(batch?.context?.slot)&&batch.context.slot>=first&&Array.isArray(batch.value)&&batch.value.length===3,
    'incomplete or regressed finalized account batch');
  const last=await rpc('getSlot',[{commitment:'finalized'}]);
  const genesisAfter=await rpc('getGenesisHash',[]);
  const after=configIdentity(await get('/api/config'));
  return {schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date().toISOString(),
    configBefore:project(before),configAfter:project(after),registry:{total:1,coins:[row]},
    genesisBefore,genesisAfter,firstFinalizedSlot:first,lastFinalizedSlot:last,addresses,
    batch:{context:{slot:batch.context.slot},value:batch.value.map(publicAccount)}};
}
