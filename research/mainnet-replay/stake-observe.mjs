// Read-only mainnet ELF evidence. No transaction, wallet, signing or authority changes.
// The fixed pin is the published Lean Directory stake experiment's exact code region,
// not the normalized trailing-zero digest used by the general THUS Guard.
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { PublicKey } from '@solana/web3.js';

export const STAKE_PIN=Object.freeze(JSON.parse(await readFile(new URL('./stake-pin.json',import.meta.url),'utf8')));
const MAX_RESPONSE=1024*1024;
const MAX_OBSERVATION=1024*1024;
const SCOPE='Exact ELF identity from an RPC-reported finalized observation; not authenticated consensus, SVM execution, proof verification or a security audit.';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function ensure(condition,message){if(!condition)throw new Error(message);}
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const obj=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
function strictBase64(s){
  ensure(typeof s==='string'&&s.length>0&&s.length<=MAX_RESPONSE,'Invalid account encoding or size');
  const bytes=Buffer.from(s,'base64');
  ensure(bytes.toString('base64')===s,'Noncanonical base64 account encoding');
  return bytes;
}
export function programDataAddress(pin=STAKE_PIN){
  const program=new PublicKey(pin.program);
  return PublicKey.findProgramAddressSync([program.toBuffer()],new PublicKey(pin.loader))[0];
}
function accountRecord(value){
  ensure(obj(value)&&typeof value.owner==='string'&&typeof value.executable==='boolean','Missing or malformed RPC account');
  ensure(Array.isArray(value.data)&&value.data.length===2&&value.data[1]==='base64','Expected uncompressed base64 account data');
  const bytes=strictBase64(value.data[0]);
  if(value.space!==undefined&&value.space!==null)ensure(uint(value.space)&&value.space===bytes.length,'RPC account size mismatch');
  return {owner:value.owner,executable:value.executable,dataBase64:value.data[0]};
}
export function verifyObservation(o,pin=STAKE_PIN){
  ensure(obj(o)&&o.schema==='thus-mainnet-elf-v1','Unsupported observation schema');
  ensure(o.genesisHash===pin.genesisHash,'Mainnet genesis hash mismatch');
  ensure(o.commitment==='finalized'&&uint(o.contextSlot)&&o.contextSlot>=pin.minContextSlot,'Missing or stale finalized context');
  ensure(typeof o.observedAt==='string'&&Number.isFinite(Date.parse(o.observedAt)),'Invalid observation time');
  const dataAddress=programDataAddress(pin);
  ensure(o.program===pin.program&&o.programData===dataAddress.toBase58(),'Noncanonical program identity');
  const a=o.programAccount,d=o.programDataAccount;
  ensure(obj(a)&&a.owner===pin.loader&&a.executable===true,'Invalid Program owner or executable flag');
  ensure(obj(d)&&d.owner===pin.loader&&d.executable===false,'Invalid ProgramData owner or executable flag');
  const program=strictBase64(a.dataBase64),data=strictBase64(d.dataBase64);
  ensure(program.length===36&&program.readUInt32LE(0)===2&&program.subarray(4).equals(dataAddress.toBuffer()),'Invalid ProgramData pointer');
  ensure(data.length>45&&data.readUInt32LE(0)===3,'Invalid ProgramData header');
  const deploymentSlot=data.readBigUInt64LE(4);
  ensure(deploymentSlot<=BigInt(o.contextSlot)&&deploymentSlot.toString()===pin.deploymentSlot,'Deployment slot differs from pinned image');
  ensure(data[12]===0&&pin.authority===null,'Expected no upgrade authority');
  const elf=data.subarray(45);
  ensure(elf.length>=4&&elf.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46])),'Missing ELF magic');
  const actualHash=hash(elf);
  ensure(elf.length===pin.bytes&&actualHash===pin.sha256,
    'Exact ELF differs from pin: observed '+elf.length+' bytes, SHA-256 '+actualHash);
  return {elf,report:{schema:'thus-mainnet-elf-result-v1',scope:SCOPE,program:pin.program,
    programData:dataAddress.toBase58(),genesisHash:o.genesisHash,commitment:o.commitment,
    contextSlot:o.contextSlot,observedAt:o.observedAt,deploymentSlot:deploymentSlot.toString(),
    upgradeAuthority:null,bytes:elf.length,sha256:actualHash,exactPinMatch:true,
    reference:pin.source,execution:'not-run',proof:'not-run',provenance:'unsigned-rpc-observation'}};
}
// The transport admits exactly the two read-only RPC methods used here.
export function makeReadOnlyRpc(endpoint='https://api.mainnet-beta.solana.com',fetchImpl=globalThis.fetch){
  const url=new URL(endpoint);
  ensure(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash,'Use an HTTPS RPC endpoint without URL credentials or fragment');
  return async(method,params=[])=>{
    ensure(method==='getGenesisHash'||method==='getMultipleAccounts','RPC method not allowed');
    let response;
    try{
      response=await fetchImpl(url,{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    }catch{throw new Error('RPC transport failed or timed out');}
    ensure(response.ok,'RPC HTTP '+response.status);
    const length=response.headers.get('content-length');
    if(length!==null)ensure(Number(length)<=MAX_RESPONSE,'RPC response exceeds size limit');
    ensure(response.body,'Empty RPC response');
    const reader=response.body.getReader(),chunks=[];
    let size=0;
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>MAX_RESPONSE){await reader.cancel();throw new Error('RPC response exceeds size limit');}
        chunks.push(Buffer.from(value));
      }
    }finally{reader.releaseLock();}
    let message;
    try{message=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('Invalid RPC JSON');}
    ensure(obj(message)&&message.jsonrpc==='2.0'&&message.id===1&&!message.error&&Object.hasOwn(message,'result'),'RPC method returned an error or invalid result');
    return message.result;
  };
}
export async function captureObservation(rpc,pin=STAKE_PIN,now=()=>new Date()){
  ensure(await rpc('getGenesisHash')===pin.genesisHash,'Mainnet genesis hash mismatch');
  const programData=programDataAddress(pin).toBase58();
  const response=await rpc('getMultipleAccounts',[[pin.program,programData],
    {encoding:'base64',commitment:'finalized',minContextSlot:pin.minContextSlot}]);
  ensure(obj(response)&&Array.isArray(response.value)&&response.value.length===2,'Incomplete program account pair');
  const o={schema:'thus-mainnet-elf-v1',genesisHash:pin.genesisHash,commitment:'finalized',
    contextSlot:response.context?.slot,observedAt:now().toISOString(),program:pin.program,programData,
    programAccount:accountRecord(response.value[0]),programDataAccount:accountRecord(response.value[1])};
  ensure(await rpc('getGenesisHash')===pin.genesisHash,'RPC genesis changed during observation');
  verifyObservation(o,pin);
  return o;
}
async function loadObservation(path){
  const info=await stat(path);
  ensure(info.isFile()&&info.size>0&&info.size<=MAX_OBSERVATION,'Invalid observation file size');
  const raw=await readFile(path);
  ensure(raw.length<=MAX_OBSERVATION,'Observation file exceeds size limit');
  try{return JSON.parse(raw.toString('utf8'));}catch{throw new Error('Invalid observation JSON');}
}
async function main(args){
  if(args.length!==2||!['capture','verify'].includes(args[0])){
    console.error('Usage: node research/mainnet-replay/stake-observe.mjs capture <new-output-directory> | verify <observation.json>');
    return 2;
  }
  if(args[0]==='verify'){
    const {report}=verifyObservation(await loadObservation(args[1]));
    console.log(JSON.stringify(report,null,2));
    return 0;
  }
  const rpc=makeReadOnlyRpc(process.env.THUS_READONLY_RPC_URL||undefined);
  const o=await captureObservation(rpc);
  const {elf,report}=verifyObservation(o);
  const dir=resolve(args[1]);
  await mkdir(dir,{mode:0o700});
  const save=(name,bytes)=>writeFile(join(dir,name),bytes,{flag:'wx',mode:0o600});
  await save('observation.json',JSON.stringify(o,null,2)+'\n');
  await save('stake.so',elf);
  await save('identity.json',JSON.stringify(report,null,2)+'\n');
  await save('SHA256SUMS.txt',report.sha256+'  stake.so\n');
  console.log(JSON.stringify(report,null,2));
  return 0;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{process.exitCode=await main(process.argv.slice(2));}
  catch(e){console.error('THUS mainnet observation failed: '+(e instanceof Error?e.message:'Unknown error'));process.exitCode=1;}
}
