// Read-only finalized RPC observations; independent of the existing watch.
// No keys, signing, sending, authority changes, or launch hold-policy changes.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { BUILDS, SOURCE, execOf, programDataOf, programDataHead, PROGRAM_DATA_HEAD, LOADER_UPGRADEABLE, LOADER_FINAL } from './builds.mjs';
import { GENESIS } from './rpc.mjs';

export const TOKEN_LEGACY='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const SCOPE='Read-only RPC-reported finalized program and legacy SPL mint observations; not consensus, deployed bytecode correctness, or financial safety verification.';
const MAX_MINTS=64, MAX_HISTORY=60, MAX_CODE=10*1024*1024;
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const uint=n=>Number.isSafeInteger(n) && n>=0;
const decimal=s=>typeof s==='string' && /^(0|[1-9]\d{0,19})$/.test(s) && BigInt(s)<2n**64n;
const key=s=>new PublicKey(s).toBase58();
const validKey=s=>{try{return typeof s==='string' && key(s)===s;}catch{return false;}};
const own=a=>key(a.owner);
class ObservationError extends Error {}
const ensure=(ok,message)=>{if(!ok)throw new ObservationError(message);};
const reason=e=>e instanceof ObservationError?e.message:'RPC observation unavailable';
function context(answer,min=0){
  const slot=answer?.context?.slot;
  ensure(uint(slot)&&slot>=min,'Finalized RPC context slot missing or regressed');
  return slot;
}
function executable(a){
  ensure(a&&a.executable===true,'Program account missing or not executable');
  ensure(Buffer.isBuffer(a.data)&&a.data.length>0&&a.data.length<=MAX_CODE,'Invalid program account data');
  return a;
}
function code(data){
  ensure(data.length>0&&data.length<=MAX_CODE,'Missing or oversized executable data');
  const normal=execOf(data);ensure(normal.bytes>0,'Executable data is empty');
  return {...normal,rawSha256:hash(data),rawBytes:data.length};
}
export async function readFinalizedProgram(conn,program,min=0){
  const pk=new PublicKey(program);
  const first=await conn.getAccountInfoAndContext(pk,{commitment:'finalized',minContextSlot:min});
  const firstSlot=context(first,min), info=executable(first.value), owner=own(info);
  if(owner===LOADER_FINAL)return {program,contextSlot:firstSlot,loader:owner,programData:null,deploymentSlot:null,authority:null,...code(info.data)};
  ensure(owner===LOADER_UPGRADEABLE,'Unsupported program loader');
  const pd=PublicKey.findProgramAddressSync([pk.toBuffer()],new PublicKey(LOADER_UPGRADEABLE))[0];
  const pointsTo=a=>a&&a.data.length===36&&programDataOf(a.data)?.equals(pd.toBuffer());
  ensure(pointsTo(info),'ProgramData pointer does not match canonical PDA');
  // The pointer and code must be from the same reported bank, never a cached
  // metadata head combined with a fresh executable.
  const pair=await conn.getMultipleAccountsInfoAndContext([pk,pd],{commitment:'finalized',minContextSlot:firstSlot});
  const slot=context(pair,firstSlot);
  ensure(Array.isArray(pair.value)&&pair.value.length===2,'Incomplete program account pair');
  const [current,dataAccount]=pair.value;
  executable(current);ensure(own(current)===owner&&pointsTo(current),'Program identity changed during observation');
  ensure(dataAccount&&dataAccount.executable===false&&own(dataAccount)===owner,'Invalid ProgramData account owner or executable flag');
  ensure(Buffer.isBuffer(dataAccount.data)&&dataAccount.data.length>PROGRAM_DATA_HEAD&&dataAccount.data.length<=MAX_CODE+PROGRAM_DATA_HEAD,'Invalid ProgramData account data');
  const head=programDataHead(dataAccount.data);
  ensure(head&&uint(head.slot)&&head.slot<=slot,'Invalid ProgramData deployment slot or authority encoding');
  return {program,contextSlot:slot,loader:owner,programData:pd.toBase58(),deploymentSlot:head.slot,authority:head.authority?key(head.authority):null,...code(dataAccount.data.subarray(PROGRAM_DATA_HEAD))};
}

// The THUS launch plan specifies immutable legacy SPL tokens. Token-2022
// extensions need separate policy review: do not infer missing authorities.
export function decodeLegacyMint(info,mint,contextSlot){
  ensure(info&&info.executable===false,'Mint account missing or executable');
  const owner=own(info);
  ensure(owner===TOKEN_LEGACY,owner===TOKEN_2022?'Token-2022 mint and extensions not reviewed':'Unsupported mint owner');
  const b=info.data;
  ensure(Buffer.isBuffer(b)&&b.length===82&&b[45]===1,'Invalid or uninitialized legacy SPL mint');
  const opt=offset=>{const tag=b.readUInt32LE(offset);ensure(tag===0||tag===1,'Invalid mint authority encoding');return tag===1?key(b.subarray(offset+4,offset+36)):null;};
  return {mint,contextSlot,owner,supply:b.readBigUInt64LE(36).toString(),decimals:b[44],mintAuthority:opt(0),freezeAuthority:opt(46)};
}
const fields={program:['loader','programData','deploymentSlot','authority','exec','bytes','rawSha256','rawBytes'],mint:['owner','supply','decimals','mintAuthority','freezeAuthority']};
const timeOk=s=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const optionalKey=s=>s===null||validKey(s);
const timed=(v,now)=>({...v,observedAt:new Date(now()).toISOString()});
function saved(v,k,kind){
  if(!v||!uint(v.contextSlot)||!timeOk(v.observedAt))return false;
  if(kind==='mint')return v.mint===k&&v.owner===TOKEN_LEGACY&&decimal(v.supply)&&uint(v.decimals)&&v.decimals<=255&&optionalKey(v.mintAuthority)&&optionalKey(v.freezeAuthority);
  return v.program===k&&[LOADER_FINAL,LOADER_UPGRADEABLE].includes(v.loader)&&optionalKey(v.programData)&&optionalKey(v.authority)&&hex(v.exec)&&hex(v.rawSha256)&&uint(v.bytes)&&uint(v.rawBytes)&&v.bytes>0&&v.rawBytes>=v.bytes&&v.rawBytes<=MAX_CODE&&
    (v.loader===LOADER_FINAL?v.programData===null&&v.deploymentSlot===null&&v.authority===null:v.programData!==null&&uint(v.deploymentSlot)&&v.deploymentSlot<=v.contextSlot);
}
const savedChange=v=>v&&fields[v.kind]&&validKey(v.address)&&timeOk(v.at)&&uint(v.contextSlot)&&Array.isArray(v.fields)&&v.fields.length>0&&v.fields.length<=8&&v.fields.every(f=>f&&fields[v.kind].includes(f.field)&&[f.before,f.after].every(x=>x===null||uint(x)||(typeof x==='string'&&x.length<=128)));
function changeOf(kind,address,before,after){
  if(!before)return null;
  const changes=fields[kind].filter(f=>before[f]!==after[f]).map(field=>({field,before:before[field],after:after[field]}));
  return changes.length?{kind,address,at:after.observedAt,contextSlot:after.contextSlot,fields:changes}:null;
}
function mintPolicy(v,want){
  if(!v)return 'unknown';
  if(v.decimals!==6||v.mintAuthority!==null||v.freezeAuthority!==null||(decimal(want)&&v.supply!==want))return 'differs';
  return decimal(want)?'matches':'unknown';
}
const off=v=>/^(0|false|off|no)$/i.test(String(v??'').trim());
export function guardConfig(env=process.env){
  const n=Number(String(env.THUS_GUARD_MINUTES??'15').trim());
  const everyMinutes=Math.round(Math.max(5,Math.min(60,Number.isFinite(n)&&n>0?n:15)));
  return {enabled:!off(env.THUS_GUARD??'1'),everyMinutes,maxAgeSeconds:everyMinutes*120};
}
export function emptyGuard(cluster='preview'){
  return {schema:1,enabled:false,cluster,commitment:'finalized',scanning:false,checkedAt:null,everyMinutes:15,maxAgeSeconds:1800,coverage:{registeredMints:0,monitoredMints:0,omittedMints:0},programs:[],mints:[],changes:[],scope:SCOPE};
}
export function openGuard({conn,cluster,dataDir,listCoins=()=>[],env=process.env,builds=BUILDS,now=Date.now,log=console.log}={}){
  const cfg=guardConfig(env), file=path.join(dataDir,'guard-observations.json');
  const previous=new Map(), current=new Map(), problems=new Map();
  let changes=[],lastAttempt=null,checkedAt=null,pending=null,timer=null,firstTimer=null,stopped=false;
  const registry=()=>{
    const seen=new Set(),rows=[];
    for(const c of listCoins()){
      if(!c?.chain?.mint||c.sample||c.mode!==cluster||typeof c.chain.mint!=='string'||seen.has(c.chain.mint))continue;
      seen.add(c.chain.mint);
      const supply=c.plan?.supplyRaw;
      const wantSupply=decimal(supply)?supply:uint(supply)?String(supply):null;
      rows.push({id:String(c.id),name:String(c.name),ticker:String(c.ticker),mint:c.chain.mint,wantSupply});
    }
    return {selected:rows.slice(0,MAX_MINTS),total:rows.length};
  };
  if(cfg.enabled)try{
    if(fs.statSync(file).size>1024*1024)throw Error('oversize');
    const d=JSON.parse(fs.readFileSync(file,'utf8'));
    if(d.schema===1&&GENESIS[cluster]&&d.genesis===GENESIS[cluster]){
      for(const b of builds)if(saved(d.programs?.[b.program],b.program,'program'))previous.set('p:'+b.program,d.programs[b.program]);
      for(const c of registry().selected)if(saved(d.mints?.[c.mint],c.mint,'mint'))previous.set('m:'+c.mint,d.mints[c.mint]);
      changes=Array.isArray(d.changes)?d.changes.filter(savedChange).slice(-MAX_HISTORY):[];
    }
  }catch{/* Disk observations are only baselines, never current evidence. */}
  function save(){
    try{
      const tmp=file+'.'+process.pid+'.tmp',p=Object.create(null),m=Object.create(null);
      for(const [k,v] of previous)(k.startsWith('p:')?p:m)[k.slice(2)]=v;
      fs.writeFileSync(tmp,JSON.stringify({schema:1,genesis:GENESIS[cluster],programs:p,mints:m,changes})+'\n',{mode:0o600});
      fs.renameSync(tmp,file);
    }catch{log('[thus] Guard could not persist its observation history');}
  }
  function freshness(k){
    const v=current.get(k)||null,age=v?now()-Date.parse(v.observedAt):Infinity,problem=problems.get(k)||null;
    const state=!cfg.enabled?'disabled':!v?'unavailable':problem||age<0||age>cfg.maxAgeSeconds*1000?'stale':'fresh';
    return {state,last:v,problem};
  }
  function view(){
    const {selected,total}=registry();
    const programs=builds.map(b=>{
      const f=freshness('p:'+b.program);
      return {id:b.id,name:b.name,program:b.program,...f,
        codeMatch:f.state==='fresh'?(f.last.exec===b.exec&&f.last.bytes===b.bytes?'matches-pinned':'differs-from-pinned'):'unknown',
        codeAuthority:f.state==='fresh'?(f.last.authority===null?'no-upgrade-authority':'upgrade-authority-present'):'unknown',
        pinnedExec:b.exec,pinnedBytes:b.bytes};
    });
    const mints=selected.map(c=>{const f=freshness('m:'+c.mint);return {...c,...f,configuration:f.state==='fresh'?mintPolicy(f.last,c.wantSupply):'unknown'};});
    return {schema:1,enabled:cfg.enabled,cluster,commitment:'finalized',scanning:!!pending,checkedAt,everyMinutes:cfg.everyMinutes,maxAgeSeconds:cfg.maxAgeSeconds,
      coverage:{registeredMints:total,monitoredMints:selected.length,omittedMints:total-selected.length},programs,mints,changes:changes.slice().reverse(),pinned:{repo:SOURCE.repo,commit:SOURCE.commit},scope:SCOPE};
  }
  async function scan(){
    const selected=registry().selected;
    const active=new Set([...builds.map(b=>'p:'+b.program),...selected.map(c=>'m:'+c.mint)]);
    const results=new Map(),failed=new Map(),minFor=k=>previous.get(k)?.contextSlot??0;
    try{
      ensure(GENESIS[cluster]&&await conn.getGenesisHash()===GENESIS[cluster],'RPC genesis does not match the configured cluster');
      for(const b of builds){
        const k='p:'+b.program;
        try{results.set(k,timed(await readFinalizedProgram(conn,b.program,minFor(k)),now));}catch(e){failed.set(k,reason(e));}
      }
      const valid=selected.filter(c=>{if(validKey(c.mint))return true;failed.set('m:'+c.mint,'Invalid registered mint address');return false;});
      if(valid.length)try{
        const min=Math.max(...valid.map(c=>minFor('m:'+c.mint)));
        const response=await conn.getMultipleAccountsInfoAndContext(valid.map(c=>new PublicKey(c.mint)),{commitment:'finalized',minContextSlot:min});
        const slot=context(response,min);
        ensure(Array.isArray(response.value)&&response.value.length===valid.length,'Incomplete mint account batch');
        valid.forEach((c,i)=>{const k='m:'+c.mint;try{results.set(k,timed(decodeLegacyMint(response.value[i],c.mint,slot),now));}catch(e){failed.set(k,reason(e));}});
      }catch(e){for(const c of valid)failed.set('m:'+c.mint,reason(e));}
      ensure(await conn.getGenesisHash()===GENESIS[cluster],'RPC genesis changed during observation');
    }catch(e){results.clear();for(const k of active)failed.set(k,reason(e));}
    if(stopped)return;
    for(const map of [previous,current,problems])for(const k of map.keys())if(!active.has(k))map.delete(k);
    for(const [k,v] of results){
      const event=changeOf(k.startsWith('p:')?'program':'mint',k.slice(2),previous.get(k),v);
      if(event){changes.push(event);changes=changes.slice(-MAX_HISTORY);}
      previous.set(k,v);current.set(k,v);problems.delete(k);
    }
    for(const [k,message] of failed)problems.set(k,message);
    checkedAt=new Date(now()).toISOString();save();
  }
  function look(){
    if(!cfg.enabled||stopped)return Promise.resolve(view());
    if(pending)return pending;
    lastAttempt=now();
    pending=scan().catch(()=>{for(const k of current.keys())problems.set(k,'Guard observation failed');}).finally(()=>{pending=null;}).then(view);
    return pending;
  }
  const request=()=>{if(cfg.enabled&&!stopped&&(lastAttempt===null||now()-lastAttempt>=cfg.everyMinutes*60000))void look();return view();};
  const start=()=>{if(!cfg.enabled||stopped||timer)return;firstTimer=setTimeout(request,60000);firstTimer.unref?.();timer=setInterval(request,cfg.everyMinutes*60000);timer.unref?.();};
  const stop=()=>{stopped=true;clearTimeout(firstTimer);clearInterval(timer);firstTimer=null;timer=null;};
  return {cfg,view,request,look,start,stop};
}
