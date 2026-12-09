import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {BUILDS,LOADER_FINAL,LOADER_UPGRADEABLE,execOf} from '../server/chain/builds.mjs';
import {GENESIS} from '../server/chain/rpc.mjs';
import {readFinalizedProgram,decodeLegacyMint,openGuard,guardConfig,TOKEN_LEGACY,TOKEN_2022} from '../server/chain/guard.mjs';

const pk=n=>new PublicKey(Buffer.alloc(32,n));
const program=pk(1).toBase58(),mint=pk(2).toBase58(),authority=pk(3).toBase58(),other=pk(4).toBase58();
const pd=PublicKey.findProgramAddressSync([new PublicKey(program).toBuffer()],new PublicKey(LOADER_UPGRADEABLE))[0];
const account=(owner,data,executable=false)=>({owner:new PublicKey(owner),data,executable,lamports:1});
function programAccount(at=pd){const data=Buffer.alloc(36);data.writeUInt32LE(2,0);at.toBuffer().copy(data,4);return account(LOADER_UPGRADEABLE,data,true);}
function programData({slot=70,auth=authority,code=Buffer.from([1,2,3,0,0]),owner=LOADER_UPGRADEABLE}={}){
  const head=Buffer.alloc(45);head.writeUInt32LE(3,0);head.writeBigUInt64LE(BigInt(slot),4);
  if(auth!==null){head[12]=1;new PublicKey(auth).toBuffer().copy(head,13);}
  return account(owner,Buffer.concat([head,code]));
}
function mintAccount({supply=1000000000000000n,mintAuth=null,freezeAuth=null,decimals=6,owner=TOKEN_LEGACY}={}){
  const b=Buffer.alloc(82);b.writeBigUInt64LE(supply,36);b[44]=decimals;b[45]=1;
  for(const [offset,auth] of [[0,mintAuth],[46,freezeAuth]])if(auth!==null){b.writeUInt32LE(1,offset);new PublicKey(auth).toBuffer().copy(b,offset+4);}
  return account(owner,b);
}
function mock(){
  const s={slot:100,genesis:GENESIS.mainnet,accounts:new Map([[program,programAccount()],[pd.toBase58(),programData()],[mint,mintAccount()]]),calls:[],fail:false};
  s.conn={
    async getGenesisHash(){return s.genesis;},
    async getAccountInfoAndContext(k,opts){s.calls.push({keys:[k.toBase58()],opts});if(s.fail)throw Error('SECRET RPC detail');return {context:{slot:s.slot},value:s.accounts.get(k.toBase58())??null};},
    async getMultipleAccountsInfoAndContext(keys,opts){s.calls.push({keys:keys.map(k=>k.toBase58()),opts});if(s.fail)throw Error('SECRET RPC detail');return {context:{slot:s.slot},value:keys.map(k=>s.accounts.get(k.toBase58())??null)};}
  };return s;
}
const coin={id:'thus-fixture',name:'Thus fixture',ticker:'THUS',mode:'mainnet',chain:{mint},plan:{supplyRaw:1000000000000000}};
const builds=[{...BUILDS[0],program,...execOf(Buffer.from([1,2,3]))}];
test('finalized canonical ProgramData pair, raw and normalized hash',async()=>{
  const s=mock(),v=await readFinalizedProgram(s.conn,program,90);
  assert.equal(v.authority,authority);assert.equal(v.deploymentSlot,70);assert.equal(v.contextSlot,100);
  assert.equal(v.exec,builds[0].exec);assert.equal(v.bytes,3);assert.equal(v.rawBytes,5);assert.notEqual(v.rawSha256,v.exec);
  assert.deepEqual(s.calls.map(c=>c.opts),[{commitment:'finalized',minContextSlot:90},{commitment:'finalized',minContextSlot:100}]);
  assert.deepEqual(s.calls[1].keys,[program,pd.toBase58()]);
});
test('rejects invalid ownership, pointer, encoding, future deployment and regressed RPC context',async()=>{
  for(const mutate of [
    s=>s.accounts.set(program,programAccount(pk(5))),
    s=>s.accounts.set(pd.toBase58(),programData({owner:TOKEN_LEGACY})),
    s=>s.accounts.set(pd.toBase58(),programData({slot:101})),
    s=>{const a=programData();a.data[12]=2;s.accounts.set(pd.toBase58(),a);},
    s=>s.accounts.set(pd.toBase58(),programData({code:Buffer.alloc(2)})),
    s=>{s.slot=89;},
  ]){const s=mock();mutate(s);await assert.rejects(readFinalizedProgram(s.conn,program,90));}
  const s=mock(),old=s.conn.getMultipleAccountsInfoAndContext;
  s.conn.getMultipleAccountsInfoAndContext=async(...args)=>{const a=await old(...args);a.value[0]=programAccount(pk(6));return a;};
  await assert.rejects(readFinalizedProgram(s.conn,program),/identity changed/);
});
test('legacy final loader does not fabricate a ProgramData deployment slot',async()=>{
  const s=mock();s.accounts.set(program,account(LOADER_FINAL,Buffer.from([1,2,3]),true));
  const v=await readFinalizedProgram(s.conn,program);
  assert.equal(v.authority,null);assert.equal(v.programData,null);assert.equal(v.deploymentSlot,null);assert.equal(s.calls.length,1);
});
test('legacy SPL mint parser keeps u64 supply exact; rejects extensions and bad authority encodings',()=>{
  const v=decodeLegacyMint(mintAccount({supply:2n**64n-1n,mintAuth:authority,freezeAuth:other}),mint,100);
  assert.equal(v.supply,'18446744073709551615');assert.equal(v.mintAuthority,authority);assert.equal(v.freezeAuthority,other);
  assert.throws(()=>decodeLegacyMint(mintAccount({owner:TOKEN_2022}),mint,100),/not reviewed/);
  const invalid=mintAccount();invalid.data.writeUInt32LE(2,46);
  assert.throws(()=>decodeLegacyMint(invalid,mint,100),/authority encoding/);
  assert.throws(()=>decodeLegacyMint(null,mint,100));
});
test('authority-only and mint drift; persistent history; stale, offline and wrong-cluster fail closed',async()=>{
  const s=mock(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-guard-'));
  let time=Date.parse('2026-12-09T08:00:00Z');
  const opts={conn:s.conn,cluster:'mainnet',dataDir:dir,listCoins:()=>[coin],builds,now:()=>time,log:()=>{}};
  const g=openGuard(opts);
  try{
    assert.equal(g.view().programs[0].state,'unavailable');
    const first=g.look();assert.equal(g.look(),first);
    let v=await first;assert.equal(v.programs[0].codeMatch,'matches-pinned');assert.equal(v.programs[0].codeAuthority,'upgrade-authority-present');assert.equal(v.mints[0].configuration,'matches');assert.equal(v.changes.length,0);
    s.slot++;time+=60000;s.accounts.set(pd.toBase58(),programData({auth:null}));s.accounts.set(mint,mintAccount({freezeAuth:other}));
    v=await g.look();assert.equal(v.programs[0].codeMatch,'matches-pinned');assert.equal(v.programs[0].codeAuthority,'no-upgrade-authority');assert.equal(v.mints[0].configuration,'differs');
    assert.deepEqual(v.changes.map(x=>[x.kind,x.fields.map(f=>f.field)]),[['mint',['freezeAuthority']],['program',['authority']]]);
    assert.ok(fs.existsSync(path.join(dir,'guard-observations.json')));
    time+=31*60000;assert.equal(g.view().programs[0].state,'stale');assert.equal(g.view().programs[0].codeAuthority,'unknown');
    s.fail=true;v=await g.look();assert.equal(v.programs[0].state,'stale');assert.equal(v.mints[0].configuration,'unknown');assert.ok(!JSON.stringify(v).includes('SECRET'));
    s.fail=false;s.genesis=GENESIS.devnet;v=await g.look();assert.equal(v.programs[0].codeMatch,'unknown');assert.equal(v.changes.length,2);
    s.genesis=GENESIS.mainnet;s.slot=99;v=await g.look();assert.equal(v.programs[0].state,'stale');assert.equal(v.changes.length,2);
    s.slot=103;const restart=openGuard(opts);
    assert.equal(restart.view().programs[0].state,'unavailable');assert.equal(restart.view().changes.length,2);
    v=await restart.look();assert.equal(v.programs[0].state,'fresh');assert.equal(v.changes.length,2);restart.stop();
  }finally{g.stop();fs.rmSync(dir,{recursive:true,force:true});}
});
test('deployment and raw padding drift do not conflate normalized build identity',async()=>{
  const s=mock(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-guard-'));
  const g=openGuard({conn:s.conn,cluster:'mainnet',dataDir:dir,builds,log:()=>{}});
  try{await g.look();s.slot++;s.accounts.set(pd.toBase58(),programData({slot:71,code:Buffer.from([1,2,3,0,0,0])}));
    const v=await g.look();assert.equal(v.programs[0].codeMatch,'matches-pinned');
    assert.deepEqual(v.changes[0].fields.map(f=>f.field),['deploymentSlot','rawSha256','rawBytes']);
  }finally{g.stop();fs.rmSync(dir,{recursive:true,force:true});}
});
test('bounded registry, disabled mode and polling configuration',async()=>{
  const s=mock(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-guard-'));
  const list=()=>Array.from({length:70},(_,i)=>({...coin,id:String(i),chain:{mint:pk(i+10).toBase58()}}));
  const g=openGuard({conn:s.conn,cluster:'mainnet',dataDir:dir,builds,listCoins:list,env:{THUS_GUARD:'0'},log:()=>{}});
  try{assert.deepEqual(g.view().coverage,{registeredMints:70,monitoredMints:64,omittedMints:6});
    assert.equal((await g.look()).programs[0].state,'disabled');assert.equal(s.calls.length,0);
    assert.equal(guardConfig({THUS_GUARD_MINUTES:'1'}).everyMinutes,5);
    assert.equal(guardConfig({THUS_GUARD_MINUTES:'999'}).everyMinutes,60);
    assert.equal(guardConfig({}).everyMinutes,15);
  }finally{g.stop();fs.rmSync(dir,{recursive:true,force:true});}
});
