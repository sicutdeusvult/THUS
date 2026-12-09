import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { STAKE_PIN, programDataAddress, verifyObservation, captureObservation, makeReadOnlyRpc } from './stake-observe.mjs';

// Synthetic bytes only: exercise the exact-image gate without claiming actual ELF execution.
const code=Buffer.from([0x7f,0x45,0x4c,0x46,2,1,1,0,9,0,0]);
const pin={...STAKE_PIN,bytes:code.length,sha256:createHash('sha256').update(code).digest('hex')};
const pointer=programDataAddress(pin).toBuffer();
const program=Buffer.alloc(36);program.writeUInt32LE(2);pointer.copy(program,4);
const data=Buffer.alloc(45+code.length);data.writeUInt32LE(3);data.writeBigUInt64LE(BigInt(pin.deploymentSlot),4);code.copy(data,45);
const account=(bytes,executable)=>({owner:pin.loader,executable,dataBase64:bytes.toString('base64')});
function fixture(){
  return {schema:'thus-mainnet-elf-v1',genesisHash:pin.genesisHash,commitment:'finalized',
    contextSlot:pin.minContextSlot,observedAt:'2026-12-09T08:00:00.000Z',
    program:pin.program,programData:programDataAddress(pin).toBase58(),
    programAccount:account(program,true),programDataAccount:account(data,false)};
}
test('exact code bytes including trailing zeros; no execution or proof claim',()=>{
  const {elf,report}=verifyObservation(fixture(),pin);
  assert.deepEqual(elf,code);assert.equal(report.sha256,pin.sha256);assert.equal(report.bytes,code.length);
  assert.equal(report.execution,'not-run');assert.equal(report.proof,'not-run');assert.equal(report.provenance,'unsigned-rpc-observation');
  assert.throws(()=>verifyObservation(fixture()),/Exact ELF differs/);
});
test('rejects wrong cluster, stale slot, unfinalized context and wrong addresses',()=>{
  for(const [key,value] of [['genesisHash','wrong'],['contextSlot',pin.minContextSlot-1],['commitment','confirmed'],
    ['program','wrong'],['programData','wrong'],['contextSlot',NaN],['observedAt','bad']]){
    assert.throws(()=>verifyObservation({...fixture(),[key]:value},pin));
  }
});
test('rejects wrong loader, flags, pointer, authority and deployment slot',()=>{
  const mutations=[
    o=>o.programAccount.owner='wrong',o=>o.programAccount.executable=false,
    o=>o.programDataAccount.executable=true,o=>o.programDataAccount.owner='wrong',
    o=>{const b=Buffer.from(program);b[4]^=1;o.programAccount.dataBase64=b.toString('base64');},
    o=>{const b=Buffer.from(data);b[12]=1;o.programDataAccount.dataBase64=b.toString('base64');},
    o=>{const b=Buffer.from(data);b.writeBigUInt64LE(1n,4);o.programDataAccount.dataBase64=b.toString('base64');},
    o=>{const b=Buffer.from(data);b[0]=0;o.programDataAccount.dataBase64=b.toString('base64');}
  ];
  for(const mutate of mutations){const o=fixture();mutate(o);assert.throws(()=>verifyObservation(o,pin));}
});
test('rejects changed bytes, added zero padding and noncanonical base64',()=>{
  for(const b of [Buffer.concat([data,Buffer.from([0])]),Buffer.from(data.subarray(0,-1)),
    Buffer.from(data.map((x,i)=>i===data.length-2?x^1:x))]){
    const o=fixture();o.programDataAccount.dataBase64=b.toString('base64');
    assert.throws(()=>verifyObservation(o,pin),/Exact ELF differs/);
  }
  const o=fixture();o.programDataAccount.dataBase64+=' ';assert.throws(()=>verifyObservation(o,pin),/Noncanonical/);
});
const wire=a=>({owner:a.owner,executable:a.executable,data:[a.dataBase64,'base64']});
test('capture reads canonical account pair in one finalized context and checks genesis before and after',async()=>{
  const o=fixture(),calls=[];
  const rpc=async(method,params)=>{calls.push([method,params]);return method==='getGenesisHash'?pin.genesisHash:
    {context:{slot:o.contextSlot},value:[wire(o.programAccount),wire(o.programDataAccount)]};};
  const result=await captureObservation(rpc,pin,()=>new Date(o.observedAt));
  assert.deepEqual(result,o);
  assert.deepEqual(calls.map(x=>x[0]),['getGenesisHash','getMultipleAccounts','getGenesisHash']);
  assert.deepEqual(calls[1][1],[[pin.program,o.programData],{encoding:'base64',commitment:'finalized',minContextSlot:pin.minContextSlot}]);
});
test('capture fails closed on missing account or switched cluster',async()=>{
  await assert.rejects(captureObservation(async method=>method==='getGenesisHash'?pin.genesisHash:
    {context:{slot:pin.minContextSlot},value:[null,null]},pin),/account/);
  let genesisCalls=0;const o=fixture();
  await assert.rejects(captureObservation(async method=>method==='getGenesisHash'?
    (++genesisCalls===1?pin.genesisHash:'wrong'):
    {context:{slot:o.contextSlot},value:[wire(o.programAccount),wire(o.programDataAccount)]},pin),/genesis changed/);
});
test('transport cannot send transactions; rejects HTTP, malformed replies, RPC errors and oversized response',async()=>{
  let calls=0;
  const rpc=makeReadOnlyRpc('https://rpc.example',async(url,options)=>{
    calls++;assert.equal(options.redirect,'error');assert.equal(JSON.parse(options.body).method,'getGenesisHash');
    return new Response(JSON.stringify({jsonrpc:'2.0',id:1,result:pin.genesisHash}));
  });
  assert.equal(await rpc('getGenesisHash'),pin.genesisHash);
  await assert.rejects(rpc('sendTransaction',['bad']),/not allowed/);assert.equal(calls,1);
  assert.throws(()=>makeReadOnlyRpc('http://rpc.example'),/HTTPS/);
  for(const make of [()=>new Response('',{status:429}),()=>new Response('bad'),
    ()=>new Response(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-1}})),
    ()=>new Response('x'.repeat(1024*1024+1))]){
    await assert.rejects(makeReadOnlyRpc('https://rpc.example',async()=>make())('getGenesisHash'));
  }
});
