// Read-only production-configuration candidate review. No wallet, signer,
// transaction builder, funding, deployment, authority change or server route.
// This checker never authorizes or generates a production executable.
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {readFinalizedProgram,decodeLegacyMint,TOKEN_LEGACY,TOKEN_2022} from '../../server/chain/guard.mjs';
import {LOADER_FINAL,LOADER_UPGRADEABLE,BUILDS} from '../../server/chain/builds.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';

const SYSTEM='11111111111111111111111111111111';
const ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const FIXTURE_MINT='11111111111111111111111111111112';
const FIXTURE_PROGRAM=new PublicKey(Buffer.alloc(32,9)).toBase58();
const RESERVED=new Set([SYSTEM,ATA,TOKEN_LEGACY,TOKEN_2022,LOADER_FINAL,LOADER_UPGRADEABLE,
  FIXTURE_MINT,FIXTURE_PROGRAM,...BUILDS.map(b=>b.program)]);
const MAX=(1n<<64n)-1n, MAX_LAG=150;
export class PreflightError extends Error {}
const need=(ok,msg)=>{if(!ok)throw new PreflightError(msg);};
const hash=b=>createHash('sha256').update(b).digest('hex');
const pk=s=>new PublicKey(s);
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function fields(v,names,label){
  need(v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).sort().join(',')===names.split(' ').sort().join(','),label+': unexpected or missing fields');
}
function key(v,label){
  let k;try{k=pk(v);}catch{throw new PreflightError(label+': explicit canonical address required');}
  need(typeof v==='string'&&k.toBase58()===v,label+': explicit canonical address required');
  return v;
}
function u64(v,label){
  need(typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)&&BigInt(v)<=MAX,label+': exact u64 decimal string required');
  return BigInt(v);
}
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const derive=(seeds,program)=>PublicKey.findProgramAddressSync(seeds,pk(program))[0].toBase58();
function pinOf(p){
  fields(p,'loader programData deploymentSlot authority rawSha256 rawBytes','token program pin');
  need([LOADER_FINAL,LOADER_UPGRADEABLE].includes(p.loader),'unsupported token loader');
  need(hex(p.rawSha256)&&uint(p.rawBytes)&&p.rawBytes>0&&p.rawBytes<=10*1024*1024,'exact raw token executable hash and size required');
  if(p.loader===LOADER_FINAL){
    need(p.programData===null&&p.deploymentSlot===null&&p.authority===null,'final-loader metadata must be absent');
  }else{
    need(key(p.programData,'token ProgramData')===derive([pk(TOKEN_LEGACY).toBuffer()],LOADER_UPGRADEABLE),'noncanonical token ProgramData');
    need(uint(p.deploymentSlot),'exact token deployment slot required');
    if(p.authority!==null)key(p.authority,'token upgrade authority');
  }
  return {...p};
}
export function candidateConfig(c){
  fields(c,'schema cluster programId mint decimals expectedSupplyRaw farmId startSlot endSlot rateNum rateDen plannedRewardBudgetRaw minimumLeadSlots tokenProgramPin','candidate');
  need(c.schema===1&&c.cluster==='mainnet','only an explicitly selected mainnet candidate is supported');
  const program=key(c.programId,'programId'),mint=key(c.mint,'mint');
  need(!RESERVED.has(program)&&!RESERVED.has(mint)&&program!==mint,'fixture, reserved or aliased identity');
  need(PublicKey.isOnCurve(pk(program).toBytes()),'new program address must be on curve for the proposed upgradeable-loader deployment');
  need(uint(c.decimals)&&c.decimals<=255,'explicit mint decimals required');
  const supply=u64(c.expectedSupplyRaw,'expectedSupplyRaw'),budget=u64(c.plannedRewardBudgetRaw,'plannedRewardBudgetRaw');
  need(supply>0n&&budget>0n&&budget<=supply,'planned reward budget must be positive and within observed supply');
  const farmId=u64(c.farmId,'farmId'),start=u64(c.startSlot,'startSlot'),end=u64(c.endSlot,'endSlot');
  const num=u64(c.rateNum,'rateNum'),den=u64(c.rateDen,'rateDen'),lead=u64(c.minimumLeadSlots,'minimumLeadSlots');
  need(start<end&&den>0n&&lead>0n,'invalid term, denominator or minimum lead');
  const tokenProgramPin=pinOf(c.tokenProgramPin);
  const farm=derive([Buffer.from('farm-v1'),pk(mint).toBuffer(),le(farmId)],program);
  const addresses={program,programData:derive([pk(program).toBuffer()],LOADER_UPGRADEABLE),mint,farm,
    authority:derive([Buffer.from('authority-v1'),pk(farm).toBuffer()],program),
    principal:derive([Buffer.from('principal-v1'),pk(farm).toBuffer()],program),
    rewards:derive([Buffer.from('reward-v1'),pk(farm).toBuffer()],program)};
  need(new Set(Object.values(addresses)).size===Object.keys(addresses).length,'derived address collision');
  for(const a of Object.values(addresses)){
    need(!RESERVED.has(a)&&a!==tokenProgramPin.programData,'derived address collides with reserved or dependency identity');
  }
  // Exact integer illustration only: max possible reward reservation
  // for depositing the whole mint supply at the start. Reject potential
  // u64 reward overflow for this explicitly conservative policy. This is
  // not a promise that this deposit could be funded or executed.
  const supplyReward=supply*num*(end-start)/den;
  need(supplyReward<=MAX,'maximum full-supply reward exceeds u64 policy');
  return {config:{...c,tokenProgramPin},addresses,fullSupplyRewardRaw:String(supplyReward)};
}
function context(r,min,label){
  const n=r?.context?.slot;
  need(uint(n)&&n>=min,label+': missing or regressed finalized context');
  return n;
}
function emptyTarget(a,label){
  if(a===null)return {state:'absent',lamports:'0'};
  need(a&&a.executable===false&&key(a.owner?.toBase58?.()??a.owner,label+' owner')===SYSTEM&&
    Buffer.isBuffer(a.data)&&a.data.length===0&&uint(a.lamports)&&a.lamports>0,
    label+': occupied or incompatible account');
  return {state:'system-prefunded-empty',lamports:String(a.lamports)};
}
async function rpcCall(fn){
  try{return await fn();}catch{throw new PreflightError('finalized RPC observation unavailable or invalid');}
}
export async function inspectCandidate(conn,input){
  const {config:c,addresses,fullSupplyRewardRaw}=candidateConfig(input);
  need(await rpcCall(()=>conn.getGenesisHash())===GENESIS.mainnet,'RPC genesis is not mainnet');
  const first=await rpcCall(()=>conn.getSlot('finalized'));
  need(uint(first),'finalized slot unavailable');
  const dependency=await rpcCall(()=>readFinalizedProgram(conn,TOKEN_LEGACY,first));
  for(const k of Object.keys(c.tokenProgramPin)){
    need(dependency[k]===c.tokenProgramPin[k],'token dependency identity differs: '+k);
  }
  need(dependency.authority===null,'mutable token dependency requires separate review; current policy rejects it');
  const names=Object.keys(addresses),values=names.map(n=>pk(addresses[n]));
  const batch=await rpcCall(()=>conn.getMultipleAccountsInfoAndContext(values,{commitment:'finalized',minContextSlot:dependency.contextSlot}));
  const slot=context(batch,dependency.contextSlot,'candidate accounts');
  need(Array.isArray(batch.value)&&batch.value.length===values.length,'incomplete candidate account batch');
  const a=Object.fromEntries(names.map((n,i)=>[n,batch.value[i]]));
  need(a.program===null&&a.programData===null,'new program or ProgramData address already occupied');
  const mint=await rpcCall(()=>decodeLegacyMint(a.mint,c.mint,slot));
  need(uint(a.mint.lamports)&&a.mint.lamports>0,'invalid mint lamports');
  need(mint.decimals===c.decimals&&mint.supply===c.expectedSupplyRaw,'mint decimals or supply differ from explicit configuration');
  need(mint.mintAuthority===null&&mint.freezeAuthority===null,'unsafe mint or freeze authority');
  const targets={};
  for(const n of ['farm','authority','principal','rewards'])targets[n]=emptyTarget(a[n],n);
  const last=await rpcCall(()=>conn.getSlot('finalized'));
  need(uint(last)&&last>=slot&&last-dependency.contextSlot<=MAX_LAG&&last-slot<=MAX_LAG,
    'finalized observations too old or inconsistent');
  need(await rpcCall(()=>conn.getGenesisHash())===GENESIS.mainnet,'RPC genesis changed during observation');
  need(BigInt(c.startSlot)>=BigInt(last)+BigInt(c.minimumLeadSlots),'insufficient lead before farming starts');
  return {schema:1,scope:'unsigned read-only RPC-reported configuration observation; not consensus or deployment authorization',
    config:c,addresses,genesis:GENESIS.mainnet,firstFinalizedSlot:first,lastFinalizedSlot:last,
    candidateContextSlot:slot,tokenProgram:dependency,mint:{...mint,rawSha256:hash(a.mint.data),rawBytes:a.mint.data.length},
    targets,fullSupplyRewardRaw,configurationMatchesObservation:true,
    productionExecutableVerified:false,independentReviewComplete:false,mainnetDeploymentApproved:false,
    fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false};
}
// A second boundary for the CLI: only these read methods can leave the
// process. No batched JSON-RPC, transaction simulation or write endpoint.
const READ_METHODS=new Set(['getGenesisHash','getSlot','getAccountInfo','getMultipleAccounts']);
export function readOnlyFetch(fetchImpl){
  return async(url,init)=>{
    let body;try{body=JSON.parse(String(init?.body));}catch{throw new PreflightError('invalid RPC request');}
    need(init?.method==='POST'&&body&&!Array.isArray(body)&&READ_METHODS.has(body.method),'RPC method not allowed');
    return fetchImpl(url,{...init,redirect:'error'});
  };
}
