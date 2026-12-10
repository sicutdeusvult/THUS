// Actual SBF V2 ordinary paths with fully funded synthetic genesis only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,createTransferCheckedInstruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {LIMITS,initialWalletCampaign,transition} from '../farm-release/wallet-exit-policy.mjs';
const DAY=86400n,WEEK=7n*DAY,END=365n*DAY,START=1800000000;
const pk=s=>new PublicKey(s),sha=b=>createHash('sha256').update(b).digest('hex');
const program=new PublicKey(Buffer.alloc(32,10)),mint=new PublicKey('11111111111111111111111111111112');
const token=TOKEN_PROGRAM_ID,system='11111111111111111111111111111111';
const derive=(seeds,p=program)=>PublicKey.findProgramAddressSync(seeds,p)[0];
const farm=derive([Buffer.from('farm-v2'),mint.toBuffer()]);
const authority=derive([Buffer.from('authority-v2'),farm.toBuffer()]);
const principal=derive([Buffer.from('principal-v2'),farm.toBuffer()]);
const rewards=derive([Buffer.from('reward-v2'),farm.toBuffer()]);
const wallet=k=>derive([Buffer.from('wallet-v2'),farm.toBuffer(),k.publicKey.toBuffer()]);
const ata=k=>derive([k.publicKey.toBuffer(),token.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID);
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isWritable,isSigner});
function farmBytes(s){
  const b=Buffer.alloc(80);b.write('THUSFRM3');
  [s.now,s.next,s.principal,s.free,s.reserved,s.paid].forEach((v,i)=>b.writeBigUInt64LE(v,8+8*i));
  b.writeBigUInt64LE(s.exposure&((1n<<64n)-1n),56);b.writeBigUInt64LE(s.exposure>>64n,64);
  b.writeBigUInt64LE(BigInt(START),72);
  return b;
}
function walletBytes(k,v,id){
  const b=Buffer.alloc(90);b.write('THUSWLT2');k.publicKey.toBuffer().copy(b,8);b[40]=v?1:0;
  [id,v?.amount??0n,v?.opened??0n,v?.maximum??0n,v?.claimed??0n].forEach((n,i)=>b.writeBigUInt64LE(n,41+8*i));
  if(v&&v.requested!==null){b[81]=1;b.writeBigUInt64LE(v.requested,82);}
  return b;
}
const stringify=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?String(v):v);
test('V2 actual local SBF: authenticated deposits, cumulative claims, delayed exits, exact CPI and state',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const report=process.env.THUS_FARM_V2_RUNTIME_REPORT;
  assert.ok(artifact&&report&&/^[a-f0-9]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');assert.equal(sha(elf),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10,now:START});
  bank.svm.addProgramFromFile(program.toBase58(),artifact);
  const a=Keypair.fromSeed(Buffer.alloc(32,21)),b=Keypair.fromSeed(Buffer.alloc(32,22)),fee=Keypair.fromSeed(Buffer.alloc(32,23));
  const owners=[a,b];for(const k of [...owners,fee])bank.fund(k.publicKey,10);
  let s=initialWalletCampaign();
  const expectedWallet=new Map(),initialUser=1000000n*1000000n,supply=LIMITS.budget+2n*initialUser;
  const balances=new Map([[principal.toBase58(),0n],[rewards.toBase58(),LIMITS.budget],...owners.map(k=>[ata(k).toBase58(),initialUser])]);
  const tokOwners=new Map([[principal.toBase58(),authority.toBase58()],[rewards.toBase58(),authority.toBase58()],...owners.map(k=>[ata(k).toBase58(),k.publicKey.toBase58()])]);
  const set=(address,owner,data,lamports=10000000n)=>bank.svm.setAccount({address:address.toBase58(),programAddress:owner,data,lamports,executable:false,space:BigInt(data.length)});
  set(farm,program.toBase58(),farmBytes(s));set(authority,system,Buffer.alloc(0));
  const m=mintData(supply);m[44]=6;set(mint,token.toBase58(),m);
  for(const [key,n] of balances)set(pk(key),token.toBase58(),tokenData(tokOwners.get(key),n,mint.toBase58()));
  for(const k of owners){set(wallet(k),program.toBase58(),Buffer.alloc(90));expectedWallet.set(k.publicKey.toBase58(),Buffer.alloc(90));}
  const addresses=[farm,authority,mint,principal,rewards,...owners.flatMap(k=>[k.publicKey,ata(k),wallet(k)])].map(k=>k.toBase58());
  assert.equal(new Set(addresses).size,addresses.length);
  const snapshot=()=>addresses.map(x=>bank.acct(x));
  const stateHash=()=>sha(Buffer.from(stringify(snapshot())));
  const exact=(key,owner,data,lamports=10000000)=>{
    const x=bank.acct(key);assert.ok(x,'missing '+key);
    assert.equal(x.owner,owner);assert.equal(x.executable,false);assert.equal(x.space,data.length);assert.equal(x.lamports,lamports);
    assert.deepEqual(Buffer.from(x.data[0],'base64'),data);
  };
  const check=()=>{
    exact(farm.toBase58(),program.toBase58(),farmBytes(s));exact(mint.toBase58(),token.toBase58(),m);
    exact(authority.toBase58(),system,Buffer.alloc(0));
    for(const [k,n] of balances)exact(k,token.toBase58(),tokenData(tokOwners.get(k),n,mint.toBase58()));
    for(const k of owners){exact(wallet(k).toBase58(),program.toBase58(),expectedWallet.get(k.publicKey.toBase58()));
      exact(k.publicKey.toBase58(),system,Buffer.alloc(0),10000000000);}
    assert.equal(balances.get(principal.toBase58()),s.principal);
    assert.equal(balances.get(rewards.toBase58()),s.free+s.reserved);
    assert.equal([...balances.values()].reduce((x,y)=>x+y,0n),supply);
  };
  const tags={deposit:1,claim:2,requestExit:3,exit:4};
  const ix=(kind,k,id,n=0n)=>new TransactionInstruction({programId:program,
    keys:[meta(k.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal,true),meta(rewards,true),meta(ata(k),true),meta(token),meta(wallet(k),true)],
    data:Buffer.concat([Buffer.from([tags[kind]]),le(id),...(kind==='deposit'?[le(n)]:[])])});
  const tx=(...ins)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ins);
  const at=t=>{const delta=Number(t)-(bank.time()-START);assert.ok(delta>=0);bank.ahead(delta);assert.equal(bank.time()-START,Number(t));};
  const event=(kind,k,id,t,n=0n,signed=true)=>({kind,wallet:k.publicKey.toBase58(),id:String(id),amount:String(n),at:String(t),signed});
  const evidence=[];
  const apply=async(kind,k,id,t,n=0n)=>{
    at(t);const pred=transition(s,event(kind,k,id,t,n)),r=pred.receipt,pre=stateHash();
    const sig=await bank.send(tx(ix(kind,k,id,n)),[fee,k]);const receipt=bank.history.get(sig);
    assert.ok(receipt&&receipt.units>0);
    const idx=receipt.top.findIndex(v=>v.programId===program.toBase58());assert.ok(idx>=0);
    const wants=[];
    for(const [src,dst,signer,amount] of [[ata(k),principal,k.publicKey,r.principalIn],[principal,ata(k),authority,r.principalOut],[rewards,ata(k),authority,r.rewardOut]]){
      if(amount===0n)continue;
      wants.push(createTransferCheckedInstruction(src,mint,dst,signer,amount,6,[],token));
      balances.set(src.toBase58(),balances.get(src.toBase58())-amount);
      balances.set(dst.toBase58(),balances.get(dst.toBase58())+amount);
    }
    assert.equal(receipt.inner.length,wants.length?1:0);
    if(wants.length){
      assert.equal(receipt.inner[0].index,idx);
      const legs=receipt.inner[0].instructions;assert.equal(legs.length,wants.length);
      wants.forEach((want,i)=>{
        const got=legs[i];assert.equal(got.programId,token.toBase58());assert.equal(got.stackHeight,2);
        assert.deepEqual(got.accounts,want.keys.map(m=>m.pubkey.toBase58()));
        assert.deepEqual(Buffer.from(bs58.decode(got.data)),Buffer.from(want.data));
      });
    }
    s=pred.state;expectedWallet.set(k.publicKey.toBase58(),walletBytes(k,s.positions.get(id),id));
    check();
    evidence.push({kind,wallet:k.publicKey.toBase58(),id,at:t,computeUnits:receipt.units,
      principalIn:r.principalIn,principalOut:r.principalOut,rewardOut:r.rewardOut,readyAt:r.readyAt,
      cpiCount:wants.length,preStateSha256:pre,postStateSha256:stateHash()});
    return r;
  };
  const reject=(label,k,instruction,t,sign=true)=>{
    at(t);const before=snapshot(),pre=stateHash();
    const tr=tx(instruction);tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();
    if(sign)tr.sign(fee,k);else tr.sign(fee);
    const result=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(result.error?.code,-32002,label);
    const logs=result.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${program.toBase58()} invoke [1]`).length,1,label);
    const errors=logs.filter(l=>l.startsWith(`Program ${program.toBase58()} failed:`));
    assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${token.toBase58()} invoke`)).length,0,label);
    assert.deepEqual(snapshot(),before,label);assert.equal(stateHash(),pre);check();
    evidence.push({kind:'rejection',label,at:t,preStateSha256:pre,postStateSha256:stateHash(),error:errors[0]});
  };
  check();
  reject('minimum-minus-one',a,ix('deposit',a,0n,LIMITS.minimum-1n),0n);
  reject('maximum-plus-one',a,ix('deposit',a,0n,LIMITS.walletCap+1n),0n);
  const unsigned=ix('deposit',a,0n,LIMITS.minimum);unsigned.keys[0].isSigner=false;
  reject('missing-signature',a,unsigned,0n,false);
  await apply('deposit',a,0n,0n,LIMITS.minimum);
  reject('second-active-position',a,ix('deposit',a,1n,LIMITS.minimum),0n);
  await apply('deposit',b,1n,0n,LIMITS.walletCap);
  const substituted=ix('claim',b,0n);substituted.keys[8].pubkey=wallet(a);
  reject('substituted-wallet-PDA',b,substituted,DAY);
  reject('unrequested-exit',a,ix('exit',a,0n),DAY);
  assert.equal((await apply('claim',a,0n,10n*DAY)).rewardOut,3000n*1000000n);
  assert.equal((await apply('requestExit',a,0n,10n*DAY)).readyAt,17n*DAY);
  reject('reset-request',a,ix('requestExit',a,0n),11n*DAY);
  assert.equal((await apply('claim',a,0n,13n*DAY)).rewardOut,900n*1000000n);
  reject('duplicate-claim',a,ix('claim',a,0n),13n*DAY);
  reject('one-second-early',a,ix('exit',a,0n),17n*DAY-1n);
  const out=await apply('exit',a,0n,17n*DAY);
  assert.equal(out.principalOut,LIMITS.minimum);assert.equal(out.rewardOut,1200n*1000000n);
  reject('repeated-exit',a,ix('exit',a,0n),17n*DAY);
  await apply('deposit',a,2n,18n*DAY,LIMITS.walletCap);
  reject('old-nonce',a,ix('claim',a,0n),19n*DAY);
  await apply('requestExit',b,1n,END-DAY);
  await apply('requestExit',a,2n,END-DAY);
  assert.equal((await apply('claim',b,1n,END)).rewardOut,182500n*1000000n);
  reject('term-ended-not-ready',b,ix('exit',b,1n),END);
  reject('no-post-term-reward',b,ix('claim',b,1n),END+DAY);
  const late=await apply('exit',b,1n,END+6n*DAY);
  assert.equal(late.principalOut,LIMITS.walletCap);assert.equal(late.rewardOut,0n);
  const last=await apply('exit',a,2n,END+6n*DAY);
  assert.equal(last.principalOut,LIMITS.walletCap);assert.equal(last.rewardOut,173500n*1000000n);
  assert.equal(s.principal,0n);assert.equal(s.reserved,0n);check();
  const accepted=evidence.filter(x=>x.kind!=='rejection').length,rejected=evidence.length-accepted;
  assert.equal(accepted,12);assert.equal(rejected,13);
  writeFileSync(report,JSON.stringify(JSON.parse(stringify({schema:1,scope:'unsigned local V2 SBF preallocated funded synthetic fixture',
    elfSha256:digest,elfBytes:elf.length,accepted,rejected,evidence,productionExecutableVerified:false,mainnetDeploymentApproved:false})),null,2)+'\n');
  console.log('V2 actual runtime:',accepted,'accepted,',rejected,'rejected, exact clock/deadline, CPI and protected state matched.');
});
