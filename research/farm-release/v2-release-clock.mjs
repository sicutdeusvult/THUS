// Read-only V2 combined identity and finalized Clock preflight.
// Existing asset/vacancy validators are reused on projections of ONE
// raw batch; no second account read or synthesized absence.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
import {AssetError,ORIGIN,RPC,boundedJSON,configIdentity,tokenProgramData} from './observe-thus.mjs';
import {v2Targets} from './v2-vacancy.mjs';
import {verifyV2ObservationPair,reviewTerms} from './bind-v2-draft.mjs';
import {verifyTreasuryConfig,inspectTreasuryAccount} from './fixed-recovery-recipient.mjs';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const PROFILE=read('./confirmed-campaign.json');
const HISTORICAL=read('./thus-observed-asset.json');
export const CLOCK='SysvarC1ock11111111111111111111111111111111';
export const SYSVAR_OWNER='Sysvar1111111111111111111111111111111111111';
// Conservative review gate only. Neither threshold is a chain guarantee
// nor proof that the clock progresses. Recheck at actual release.
export const MAX_CLOCK_SKEW_SECONDS=300;
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const need=(ok,msg)=>{if(!ok)throw new AssetError(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const cfg=c=>({name:c.name,mode:c.mode,chain:{cluster:c.cluster,ready:c.ready,platformMint:c.platformMint,feeWallet:c.feeWallet}});
function addressGroups(c){
  need(c.platformMint===PROFILE.mint,'launchpad mint differs from confirmed campaign');
  const vacancy=Object.values(v2Targets(PROFILE,c.feeWallet)).map(t=>t.address);
  const asset=[PROFILE.mint,TOKEN_LEGACY,tokenProgramData()];
  const treasury=verifyTreasuryConfig().treasuryTokenAccount;
  const addresses=[...vacancy,...asset,CLOCK,treasury];
  need(addresses.length===11&&new Set(addresses).size===11&&!addresses.includes(c.feeWallet),'combined address collision');
  return {vacancy,asset,treasury,addresses};
}
function projectAccount(a){
  if(a===null)return null;
  need(a&&typeof a.executable==='boolean'&&uint(a.lamports)&&a.lamports>0&&typeof a.owner==='string'&&
    Array.isArray(a.data)&&a.data.length===2&&a.data[1]==='base64'&&typeof a.data[0]==='string'&&
    a.data[0].length<=16*1024*1024,'malformed combined account');
  const b=Buffer.from(a.data[0],'base64');
  need(b.toString('base64')===a.data[0]&&b.length<=10*1024*1024+45&&
    (a.space===undefined||a.space===b.length),'invalid combined account encoding/size');
  return {owner:a.owner,lamports:a.lamports,executable:a.executable,data:a.data.slice(),space:b.length};
}
export function decodeFinalizedClock(a,slot,observedAt){
  const c=projectAccount(a);
  need(c&&c.owner===SYSVAR_OWNER&&!c.executable&&c.space===40,'invalid Clock sysvar owner/layout');
  const b=Buffer.from(c.data[0],'base64'),clockSlot=b.readBigUInt64LE(0),time=b.readBigInt64LE(32);
  need(uint(slot)&&clockSlot===BigInt(slot),'Clock slot differs from finalized batch');
  need(time>0n&&time<=253402300799n,'invalid Clock Unix timestamp');
  const observed=Math.floor(Date.parse(observedAt)/1000);
  need(uint(observed),'invalid capture timestamp');
  const skew=Number(time)-observed;
  need(Math.abs(skew)<=MAX_CLOCK_SKEW_SECONDS,'Clock timestamp outside conservative review skew limit');
  return {slot:String(clockSlot),epochStartTimestamp:String(b.readBigInt64LE(8)),epoch:String(b.readBigUInt64LE(16)),
    leaderScheduleEpoch:String(b.readBigUInt64LE(24)),unixTimestamp:Number(time),captureUnixTimestamp:observed,
    clockMinusCaptureSeconds:skew,rawBytes:b.length,rawSha256:sha(b)};
}
export function clockReviewTerms(input,clock){
  need(uint(clock?.unixTimestamp)&&clock.unixTimestamp>0&&uint(clock?.captureUnixTimestamp),'invalid verified clock input');
  // Clock freshness is still checked independently. No scheduled date or release lead.
  return reviewTerms(input);
}
export function splitCombined(o){
  need(o?.schema===2&&o.origin===ORIGIN&&o.rpcEndpoint===RPC&&o.commitment==='finalized'&&
    typeof o.observedAt==='string'&&Number.isFinite(Date.parse(o.observedAt)),'invalid combined observation scope');
  const c=configIdentity(o.configBefore),after=configIdentity(o.configAfter);
  need(Object.keys(c).every(k=>c[k]===after[k]),'launchpad identity changed during observation');
  const groups=addressGroups(c);
  const first=o.firstFinalizedSlot,slot=o.batch?.context?.slot,last=o.lastFinalizedSlot;
  need(o.genesisBefore===GENESIS.mainnet&&o.genesisAfter===GENESIS.mainnet&&
    [first,slot,last].every(uint)&&first>=HISTORICAL.contextSlot&&first<=slot&&slot<=last&&last-first<=150,
    'mainnet genesis or finalized context differs');
  need(Array.isArray(o.addresses)&&o.addresses.length===groups.addresses.length&&
    o.addresses.every((x,i)=>x===groups.addresses[i]),'unexpected combined batch identity/order');
  need(Array.isArray(o.batch.value)&&o.batch.value.length===groups.addresses.length,'incomplete combined batch');
  const values=o.batch.value.map(projectAccount);
  const byAddress=new Map(groups.addresses.map((k,i)=>[k,values[i]]));
  const common={schema:1,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:o.observedAt,
    configBefore:cfg(c),configAfter:cfg(after),genesisBefore:o.genesisBefore,genesisAfter:o.genesisAfter,
    firstFinalizedSlot:first,lastFinalizedSlot:last};
  const select=addresses=>({...common,addresses,batch:{context:{slot},value:addresses.map(k=>byAddress.get(k))}});
  // Use the exact same finalized batch, not a second RPC or a caller-selected recipient.
  const recipient=byAddress.get(groups.treasury);
  need(recipient!==null,'fixed treasury ATA absent in finalized observation');
  let treasury;
  try{treasury=inspectTreasuryAccount(groups.treasury,recipient);}
  catch{throw new AssetError('fixed treasury ATA layout or authorities differ');}
  return {assetRaw:{...select(groups.asset),registry:o.registry},vacancyRaw:select(groups.vacancy),
    clock:decodeFinalizedClock(byAddress.get(CLOCK),slot,o.observedAt),
    treasury:{...treasury,lamports:recipient.lamports,rawSha256:sha(Buffer.from(recipient.data[0],'base64'))}};
}
async function inspect(input,raw,pin){
  const {assetRaw,vacancyRaw,clock,treasury}=splitCombined(raw);
  const evidence=await verifyV2ObservationPair(assetRaw,vacancyRaw,pin);
  const terms=clockReviewTerms(input,clock);
  return {schema:2,scope:'unsigned single-finalized-batch V2 preflight; not consensus, ownership, rent verification, runtime clock liveness or release authorization',
    observedAt:raw.observedAt,genesis:GENESIS.mainnet,firstFinalizedSlot:raw.firstFinalizedSlot,
    contextSlot:raw.batch.context.slot,lastFinalizedSlot:raw.lastFinalizedSlot,
    addresses:evidence.vacancy.addresses,states:evidence.vacancy.states,mint:evidence.asset.mint,
    observedTokenProgramPin:evidence.asset.observedTokenProgramPin,clock,terms,treasury,
    actualTreasuryAccountObserved:true,treasuryPolicyMatched:true,treasuryKeyPossessionVerified:false,
    assetRawSha256:evidence.assetRawSha256,vacancyRawSha256:evidence.vacancyRawSha256,
    sameFinalizedAccountBatch:true,actualFinalizedClockChecked:true,
    vacancyPolicyMatched:true,assetPolicyMatched:true,programKeyRoleVerified:false,programKeyPossessionVerified:false,
    tokenPinIndependentlyReviewed:false,unspentRewardPolicyReviewed:false,productionCompilationAllowed:false,
    productionExecutableVerified:false,independentReviewComplete:false,mainnetDeploymentApproved:false,
    fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false};
}
export async function inspectReleaseClock(input,raw){
  return inspect(input,raw,HISTORICAL.observedTokenProgramPin);
}
export async function inspectSyntheticClockFixture(input,raw,pin){
  const result=await inspect(input,raw,pin);
  result.scope='SYNTHETIC TEST FIXTURE ONLY; not mainnet evidence';
  result.actualFinalizedClockChecked=false;
  result.actualTreasuryAccountObserved=false;
  return result;
}
export async function captureReleaseClock(fetchImpl=globalThis.fetch){
  const get=path=>boundedJSON(fetchImpl,ORIGIN+path,{method:'GET',headers:{accept:'application/json'}},2*1024*1024);
  let id=0;
  const rpc=async(method,params)=>{
    need(['getGenesisHash','getSlot','getMultipleAccounts'].includes(method),'RPC method not allowed');
    const req=++id;
    const j=await boundedJSON(fetchImpl,RPC,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:req,method,params})},16*1024*1024);
    need(j?.jsonrpc==='2.0'&&j.id===req&&!j.error&&Object.hasOwn(j,'result'),'RPC method failed or malformed result');
    return j.result;
  };
  const before=configIdentity(await get('/api/config')),groups=addressGroups(before);
  const listed=await get('/api/coins?q='+encodeURIComponent(before.platformMint)+'&limit=2');
  need(listed?.total===1&&Array.isArray(listed.coins)&&listed.coins.length===1,'unexpected registry result');
  const row=listed.coins[0];
  need(row&&row.mint===before.platformMint&&row.creator===before.feeWallet&&
    row.platform===true&&row.ticker==='THUS'&&row.mode==='mainnet'&&row.sample===false&&
    typeof row.id==='string'&&row.id.length>0&&row.id.length<=128&&typeof row.name==='string'&&row.name.length<=128,
    'registry identity differs');
  const registry={total:1,coins:[{id:row.id,name:row.name,ticker:row.ticker,mint:row.mint,creator:row.creator,
    mode:row.mode,sample:row.sample,platform:row.platform,verified:row.verified===true}]};
  const genesisBefore=await rpc('getGenesisHash',[]);
  need(genesisBefore===GENESIS.mainnet,'RPC mainnet genesis differs');
  const first=await rpc('getSlot',[{commitment:'finalized'}]);
  need(uint(first)&&first>=HISTORICAL.contextSlot,'invalid first finalized slot');
  const batch=await rpc('getMultipleAccounts',[groups.addresses,{encoding:'base64',commitment:'finalized',minContextSlot:first}]);
  need(uint(batch?.context?.slot)&&batch.context.slot>=first&&Array.isArray(batch.value)&&
    batch.value.length===groups.addresses.length,'incomplete combined finalized batch');
  const value=batch.value.map(projectAccount);
  const last=await rpc('getSlot',[{commitment:'finalized'}]),genesisAfter=await rpc('getGenesisHash',[]);
  const after=configIdentity(await get('/api/config'));
  return {schema:2,origin:ORIGIN,rpcEndpoint:RPC,commitment:'finalized',observedAt:new Date().toISOString(),
    configBefore:cfg(before),configAfter:cfg(after),registry,genesisBefore,genesisAfter,
    firstFinalizedSlot:first,lastFinalizedSlot:last,addresses:groups.addresses,batch:{context:{slot:batch.context.slot},value}};
}
