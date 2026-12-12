// V2 proposed public program-address observation only. No signing,
// deployment, funding or production source generation. Vacancy is an
// RPC-reported observation at one finalized context, not a reservation.
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {BUILDS,LOADER_FINAL,LOADER_UPGRADEABLE} from '../../server/chain/builds.mjs';
import {TOKEN_LEGACY,TOKEN_2022} from '../../server/chain/guard.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {AssetError,ORIGIN,RPC,boundedJSON,configIdentity,tokenProgramData} from './observe-thus.mjs';
const PROFILE=JSON.parse(readFileSync(new URL('./confirmed-campaign.json',import.meta.url)));
const SYSTEM='11111111111111111111111111111111';
const ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const need=(ok,msg)=>{if(!ok)throw new AssetError(msg);};
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const pk=s=>{let k;try{k=new PublicKey(s);}catch{throw new AssetError('invalid public address');}
  need(typeof s==='string'&&k.toBase58()===s,'noncanonical public address');return k;};
const fixtureIds=[new PublicKey(Buffer.alloc(32,9)).toBase58(),new PublicKey(Buffer.alloc(32,10)).toBase58(),'11111111111111111111111111111112'];
const derive=(seeds,program)=>{const [key,bump]=PublicKey.findProgramAddressSync(seeds,program);return {address:key.toBase58(),bump};};
export function v2Targets(profile,feeWallet){
  const program=pk(profile.proposedProgramId),mint=pk(profile.mint),fee=pk(feeWallet);
  const reserved=new Set([SYSTEM,ATA,TOKEN_LEGACY,TOKEN_2022,LOADER_FINAL,LOADER_UPGRADEABLE,
    tokenProgramData(),...fixtureIds,...BUILDS.map(b=>b.program),mint.toBase58(),fee.toBase58()]);
  need(!reserved.has(program.toBase58()),'proposed program aliases a reserved identity or launchpad fee wallet');
  need(PublicKey.isOnCurve(program.toBytes()),'proposed program must be on curve for new program keypair deployment');
  const programData=derive([program.toBuffer()],pk(LOADER_UPGRADEABLE));
  const farm=derive([Buffer.from('farm-v2'),mint.toBuffer()],program);
  const child=seed=>derive([Buffer.from(seed),pk(farm.address).toBuffer()],program);
  const targets={program:{address:program.toBase58(),bump:null},programData,farm,
    authority:child('authority-v2'),principal:child('principal-v2'),rewards:child('reward-v2')};
  const addresses=Object.values(targets).map(x=>x.address);
  need(new Set(addresses).size===addresses.length&&addresses.every(a=>!reserved.has(a)),'derived identity collision');
  return targets;
}
function projectedConfig(c){
  const p=configIdentity(c);
  return {name:p.name,mode:p.mode,chain:{cluster:p.cluster,ready:p.ready,platformMint:p.platformMint,feeWallet:p.feeWallet}};
}
function matchingConfig(a,b){
  const x=configIdentity(a),y=configIdentity(b);
  need(Object.keys(x).every(k=>x[k]===y[k]),'launchpad identity changed during observation');
  return x;
}
function accountState(a){
  if(a===null)return {state:'absent',lamports:0};
  need(a&&typeof a.executable==='boolean'&&uint(a.lamports)&&a.lamports>0&&Array.isArray(a.data)&&
    a.data.length===2&&a.data[1]==='base64'&&typeof a.data[0]==='string'&&a.data[0].length<=16*1024*1024,
    'malformed candidate account');
  const owner=pk(a.owner).toBase58(),data=Buffer.from(a.data[0],'base64');
  need(data.toString('base64')===a.data[0]&&data.length<=10*1024*1024,'invalid candidate account encoding or size');
  if(a.space!==undefined)need(uint(a.space)&&a.space===data.length,'candidate account space differs');
  return {state:!a.executable&&owner===SYSTEM&&data.length===0?'system-prefunded-empty':'occupied',
    lamports:a.lamports,owner,executable:a.executable,bytes:data.length};
}
export function verifyVacancy(o,profile=PROFILE){
  need(o?.schema===1&&o.origin===ORIGIN&&o.rpcEndpoint===RPC&&o.commitment==='finalized'&&
    typeof o.observedAt==='string'&&Number.isFinite(Date.parse(o.observedAt)),'invalid vacancy observation scope');
  const c=matchingConfig(o.configBefore,o.configAfter);
  need(c.platformMint===profile.mint,'launchpad mint differs from confirmed campaign');
  const targets=v2Targets(profile,c.feeWallet),names=Object.keys(targets),addresses=names.map(n=>targets[n].address);
  need(o.genesisBefore===GENESIS.mainnet&&o.genesisAfter===GENESIS.mainnet,'RPC mainnet genesis differs');
  const first=o.firstFinalizedSlot,slot=o.batch?.context?.slot,last=o.lastFinalizedSlot;
  need([first,slot,last].every(uint)&&first<=slot&&slot<=last&&last-first<=150,'finalized observation stale or regressed');
  need(Array.isArray(o.addresses)&&o.addresses.length===addresses.length&&o.addresses.every((a,i)=>a===addresses[i]),
    'unexpected V2 account identities or order');
  need(Array.isArray(o.batch.value)&&o.batch.value.length===addresses.length,'incomplete candidate account batch');
  const states=Object.fromEntries(names.map((n,i)=>[n,accountState(o.batch.value[i])]));
  const blockers=[];
  for(const n of names){
    const s=states[n].state;
    if(n==='program'||n==='programData'){if(s!=='absent')blockers.push(n+' already occupied');}
    else if(s!=='absent'&&s!=='system-prefunded-empty')blockers.push(n+' incompatible account');
  }
  return {schema:1,scope:'unsigned read-only RPC-reported V2 vacancy observation; not authenticated consensus or authorization',
    observedAt:o.observedAt,genesis:GENESIS.mainnet,firstFinalizedSlot:first,contextSlot:slot,lastFinalizedSlot:last,
    proposedProgramId:profile.proposedProgramId,mint:profile.mint,addresses:targets,states,blockers,
    vacancyPolicyMatched:blockers.length===0,programKeyRoleVerified:false,programKeyPossessionVerified:false,
    productionStartUnixTimestamp:profile.startUnixTimestamp,productionEndUnixTimestamp:profile.endUnixTimestamp,
    productionExecutableVerified:false,independentReviewComplete:false,mainnetDeploymentApproved:false,
    fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false};
}
export async function captureVacancy(fetchImpl=globalThis.fetch){
  const get=async()=>projectedConfig(await boundedJSON(fetchImpl,ORIGIN+'/api/config',{method:'GET',headers:{accept:'application/json'}},2*1024*1024));
  let id=0;
  const rpc=async(method,params)=>{
    need(['getGenesisHash','getSlot','getMultipleAccounts'].includes(method),'RPC method not allowed');
    const req=++id;
    const j=await boundedJSON(fetchImpl,RPC,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:req,method,params})},16*1024*1024);
    need(j?.jsonrpc==='2.0'&&j.id===req&&!j.error&&Object.hasOwn(j,'result'),'RPC method failed or malformed result');
    return j.result;
  };
  const configBefore=await get(),c=configIdentity(configBefore);
  need(c.platformMint===PROFILE.mint,'launchpad mint differs from confirmed campaign');
  const addresses=Object.values(v2Targets(PROFILE,c.feeWallet)).map(t=>t.address);
  const genesisBefore=await rpc('getGenesisHash',[]);
  need(genesisBefore===GENESIS.mainnet,'RPC mainnet genesis differs');
  const first=await rpc('getSlot',[{commitment:'finalized'}]);
  need(uint(first),'invalid first finalized slot');
  const batch=await rpc('getMultipleAccounts',[addresses,{encoding:'base64',commitment:'finalized',minContextSlot:first}]);
  need(uint(batch?.context?.slot)&&batch.context.slot>=first&&Array.isArray(batch.value)&&batch.value.length===addresses.length,
    'incomplete or regressed finalized account batch');
  // Validate and project only public account fields used by the verifier.
  const value=batch.value.map(a=>{accountState(a);return a===null?null:{owner:a.owner,lamports:a.lamports,
    executable:a.executable,data:a.data,space:Buffer.from(a.data[0],'base64').length};});
  const last=await rpc('getSlot',[{commitment:'finalized'}]),genesisAfter=await rpc('getGenesisHash',[]);
  const configAfter=await get();
  return {schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date().toISOString(),
    configBefore,configAfter,genesisBefore,genesisAfter,firstFinalizedSlot:first,lastFinalizedSlot:last,addresses,
    batch:{context:{slot:batch.context.slot},value}};
}
