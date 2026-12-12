// Real local bootstrap, exact reserve funding and canonical wallet creation.
// Genesis only supplies the synthetic mint, user tokens and SOL. Never
// inject a funded Farm, vault or program-owned wallet account here.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,createTransferCheckedInstruction,createInitializeAccount3Instruction} from '@solana/spl-token';
import {startBank,svmMissing,SVM_DIR} from '../../tests/helpers/bank.mjs';
import {mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {LIMITS,initialWalletCampaign,transition} from '../farm-release/wallet-exit-policy.mjs';
const DAY=86400n,START=1800004321; // deliberately different activation clock
const pk=s=>new PublicKey(s),sha=b=>createHash('sha256').update(b).digest('hex');
const program=new PublicKey(Buffer.alloc(32,10)),mint=new PublicKey('11111111111111111111111111111112');
const token=TOKEN_PROGRAM_ID,system=SystemProgram.programId;
const derive=(seeds,p=program)=>PublicKey.findProgramAddressSync(seeds,p)[0];
const farm=derive([Buffer.from('farm-v2'),mint.toBuffer()]);
const authority=derive([Buffer.from('authority-v2'),farm.toBuffer()]);
const principal=derive([Buffer.from('principal-v2'),farm.toBuffer()]);
const rewards=derive([Buffer.from('reward-v2'),farm.toBuffer()]);
const wallet=k=>derive([Buffer.from('wallet-v2'),farm.toBuffer(),k.publicKey.toBuffer()]);
const ata=k=>derive([k.publicKey.toBuffer(),token.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID);
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isWritable,isSigner});
const key=k=>k.toBase58();
const json=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?String(v):v);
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
test('V2 actual local SBF: atomic bootstrap, fixed funding, PDA creation and delayed exit',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const report=process.env.THUS_FARM_V2_LIFECYCLE_REPORT;
  assert.ok(artifact&&report&&/^[a-f0-9]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');assert.equal(sha(elf),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10,now:START-60});bank.svm.addProgramFromFile(key(program),artifact);
  const sponsor=Keypair.fromSeed(Buffer.alloc(32,41)),user=Keypair.fromSeed(Buffer.alloc(32,42)),fee=Keypair.fromSeed(Buffer.alloc(32,43));
  for(const k of [sponsor,user,fee])bank.fund(k.publicKey,10);
  const sponsorInitial=LIMITS.budget+1000000n,userInitial=1000000n*1000000n,supply=sponsorInitial+userInitial;
  const set=(address,owner,data,lamports=10000000n)=>bank.svm.setAccount({address:key(address),programAddress:key(owner),data,lamports,executable:false,space:BigInt(data.length)});
  const m=mintData(supply);m[44]=6;set(mint,token,m);
  set(ata(sponsor),token,tokenData(key(sponsor.publicKey),sponsorInitial,key(mint)));
  set(ata(user),token,tokenData(key(user.publicKey),userInitial,key(mint)));
  for(const k of [farm,authority,principal,rewards,wallet(user)])assert.equal(bank.acct(key(k)),null);
  const rent=n=>bank.svm.minimumBalanceForRentExemption(BigInt(n));
  const prefund=rent(0);
  // Actual harmless prefunding of empty canonical addresses. This must
  // not prevent Allocate/Assign; no program-owned data is injected.
  for(const k of [farm,authority,wallet(user)]){
    bank.ahead(0);await bank.send(new Transaction().add(SystemProgram.transfer({fromPubkey:fee.publicKey,toPubkey:k,lamports:Number(prefund)})),[fee]);
    assert.equal(BigInt(bank.acct(key(k)).lamports),prefund);
  }
  const tracked=[farm,authority,mint,principal,rewards,sponsor.publicKey,user.publicKey,ata(sponsor),ata(user),wallet(user),wallet(sponsor)].map(key);
  const snapshot=()=>tracked.map(k=>bank.acct(k));
  const stateHash=()=>sha(Buffer.from(json(snapshot())));
  const evidence=[];
  const tx=(...ins)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ins);
  const boot=k=>new TransactionInstruction({programId:program,data:Buffer.from([0]),
    keys:[meta(k.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal,true),meta(rewards,true),meta(ata(k),true),meta(token),meta(system)]});
  const create=k=>new TransactionInstruction({programId:program,data:Buffer.from([5]),
    keys:[meta(k.publicKey,true,true),meta(farm),meta(wallet(k),true),meta(system)]});
  const tags={deposit:1,claim:2,requestExit:3,exit:4};
  const action=(kind,id,n=0n)=>new TransactionInstruction({programId:program,
    keys:[meta(user.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal,true),meta(rewards,true),meta(ata(user),true),meta(token),meta(wallet(user),true)],
    data:Buffer.concat([Buffer.from([tags[kind]]),le(id),...(kind==='deposit'?[le(n)]:[])])});
  const at=t=>{const d=Number(t)-(bank.time()-START);assert.ok(d>=0);bank.ahead(d);assert.equal(bank.time()-START,Number(t));};
  const reject=(label,k,ix,sign=true)=>{
    bank.ahead(0);const before=snapshot(),pre=stateHash();
    const tr=tx(ix);tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();
    if(sign)tr.sign(fee,k);else tr.sign(fee);
    const r=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(r.error?.code,-32002,label);
    const logs=r.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${key(program)} invoke [1]`).length,1,label);
    const errors=logs.filter(l=>l.startsWith(`Program ${key(program)} failed:`));
    assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${key(token)} invoke`)||l.startsWith(`Program ${key(system)} invoke`)).length,0,label);
    assert.deepEqual(snapshot(),before,label);assert.equal(stateHash(),pre);
    evidence.push({kind:'rejection',label,at:bank.time()-START,preStateSha256:pre,postStateSha256:stateHash(),error:errors[0]});
  };
  const send=async(label,k,ix,wants)=>{
    bank.ahead(0);const pre=stateHash(),sig=await bank.send(tx(ix),[fee,k]);const r=bank.history.get(sig);
    assert.ok(r&&r.units>0,label);
    const idx=r.top.findIndex(v=>v.programId===key(program));assert.ok(idx>=0);
    assert.equal(r.top.filter(v=>v.programId===key(program)).length,1);
    assert.equal(r.inner.length,wants.length?1:0,label);
    if(wants.length){
      assert.equal(r.inner[0].index,idx);
      const legs=r.inner[0].instructions;assert.equal(legs.length,wants.length,label);
      wants.forEach((want,i)=>{
        const got=legs[i];assert.equal(got.programId,key(want.programId));assert.equal(got.stackHeight,2);
        assert.deepEqual(got.accounts,want.keys.map(m=>key(m.pubkey)));
        assert.deepEqual(Buffer.from(bs58.decode(got.data)),Buffer.from(want.data));
      });
    }
    evidence.push({kind:'accepted',label,at:bank.time()-START,computeUnits:r.units,cpiCount:wants.length,preStateSha256:pre,postStateSha256:stateHash()});
  };
  const exact=(k,owner,data,lamports)=>{
    const x=bank.acct(key(k));assert.ok(x,'missing '+key(k));assert.equal(x.owner,key(owner));
    assert.equal(x.executable,false);assert.equal(x.space,data.length);assert.equal(BigInt(x.lamports),lamports);
    assert.deepEqual(Buffer.from(x.data[0],'base64'),data);
  };
  const allocated=(payer,k,size,owner,prior)=>{
    const due=rent(size)>prior?rent(size)-prior:0n;
    return {due,wants:[...(due?[SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:k,lamports:Number(due)})]:[]),
      SystemProgram.allocate({accountPubkey:k,space:size}),SystemProgram.assign({accountPubkey:k,programId:owner})]};
  };
  reject('wallet-before-activation',user,create(user));
  reject('insufficient-reserve',user,boot(user));
  const unsigned=boot(sponsor);unsigned.keys[0].isSigner=false;
  reject('unsigned-bootstrap',sponsor,unsigned,false);
  const allocations=[allocated(sponsor,farm,80,program,prefund),allocated(sponsor,principal,165,token,0n),allocated(sponsor,rewards,165,token,0n)];
  const bootstrapWants=[...allocations.flatMap(a=>a.wants),
    createInitializeAccount3Instruction(principal,mint,authority,token),
    createInitializeAccount3Instruction(rewards,mint,authority,token),
    createTransferCheckedInstruction(ata(sponsor),mint,rewards,sponsor.publicKey,LIMITS.budget,6,[],token)];
  // Execute a complete bootstrap and then fail a second bootstrap in
  // the SAME transaction. Require actual successful System/SPL legs
  // before the rejection, and exact rollback of all protected accounts.
  {
    bank.ahead(0);const before=snapshot(),pre=stateHash();
    const tr=tx(boot(sponsor),boot(sponsor));tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();tr.sign(fee,sponsor);
    const r=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(r.error?.code,-32002);
    const logs=r.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${key(program)} invoke [1]`).length,2);
    assert.equal(logs.filter(l=>l===`Program ${key(program)} success`).length,1);
    const errors=logs.filter(l=>l.startsWith(`Program ${key(program)} failed:`));
    assert.equal(errors.length,1);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l===`Program ${key(system)} success`).length,bootstrapWants.filter(x=>x.programId.equals(system)).length);
    assert.equal(logs.filter(l=>l===`Program ${key(token)} success`).length,3);
    assert.deepEqual(snapshot(),before,'compound bootstrap failure must roll back all account creation and funding');
    assert.equal(stateHash(),pre);
    evidence.push({kind:'rejection',label:'bootstrap-transaction-rollback',at:bank.time()-START,successfulTokenCpis:3,
      preStateSha256:pre,postStateSha256:stateHash(),error:errors[0]});
  }
  // The earlier compound attempt funded and then rolled back. It cannot set
  // the start. Only the later successful bootstrap fixes the timestamp.
  at(0n);
  await send('atomic-bootstrap-and-fund',sponsor,boot(sponsor),bootstrapWants);
  let s=initialWalletCampaign(),expectedWallet=Buffer.alloc(90),userSol=10000000000n;
  const sponsorSol=10000000000n-allocations.reduce((n,a)=>n+a.due,0n);
  let userTokens=userInitial;
  const check=()=>{
    exact(farm,program,farmBytes(s),rent(80));exact(authority,system,Buffer.alloc(0),prefund);
    exact(mint,token,m,10000000n);
    exact(principal,token,tokenData(key(authority),s.principal,key(mint)),rent(165));
    exact(rewards,token,tokenData(key(authority),s.free+s.reserved,key(mint)),rent(165));
    exact(ata(sponsor),token,tokenData(key(sponsor.publicKey),sponsorInitial-LIMITS.budget,key(mint)),10000000n);
    exact(ata(user),token,tokenData(key(user.publicKey),userTokens,key(mint)),10000000n);
    exact(sponsor.publicKey,system,Buffer.alloc(0),sponsorSol);exact(user.publicKey,system,Buffer.alloc(0),userSol);
    assert.equal(s.principal+s.free+s.reserved+userTokens+sponsorInitial-LIMITS.budget,supply);
  };
  check();
  const wrong=create(user);wrong.keys[2].pubkey=wallet(sponsor);
  reject('wrong-wallet-PDA',user,wrong);
  const walloc=allocated(user,wallet(user),90,program,prefund);
  await send('create-canonical-wallet',user,create(user),walloc.wants);userSol-=walloc.due;
  exact(wallet(user),program,expectedWallet,rent(90));check();
  reject('duplicate-wallet-creation',user,create(user));
  // Preserve the pre-start rejection: inject an earlier Clock timestamp at
  // an increased slot, after creating a valid wallet at the actual start.
  const {Clock}=createRequire(join(SVM_DIR,'package.json'))('litesvm');
  const c=bank.svm.getClock();bank.svm.setClock(new Clock(c.slot+1n,c.epochStartTimestamp,c.epoch,c.leaderScheduleEpoch,BigInt(START-1)));
  bank.svm.expireBlockhash();
  reject('deposit-before-start',user,action('deposit',0n,LIMITS.minimum));
  const restored=bank.svm.getClock();bank.svm.setClock(new Clock(restored.slot+1n,restored.epochStartTimestamp,restored.epoch,restored.leaderScheduleEpoch,BigInt(START)));
  bank.svm.expireBlockhash();
  const apply=async(kind,id,t,n=0n)=>{
    at(t);const pred=transition(s,{kind,wallet:key(user.publicKey),id:String(id),amount:String(n),at:String(t),signed:true});
    const p=pred.receipt,wants=[];
    for(const [src,dst,signer,amount] of [[ata(user),principal,user.publicKey,p.principalIn],[principal,ata(user),authority,p.principalOut],[rewards,ata(user),authority,p.rewardOut]]){
      if(amount>0n)wants.push(createTransferCheckedInstruction(src,mint,dst,signer,amount,6,[],token));
    }
    await send(kind,user,action(kind,id,n),wants);
    userTokens=userTokens-p.principalIn+p.principalOut+p.rewardOut;
    s=pred.state;expectedWallet=walletBytes(user,s.positions.get(id),id);
    exact(wallet(user),program,expectedWallet,rent(90));check();
    return p;
  };
  await apply('deposit',0n,0n,LIMITS.minimum);
  assert.equal((await apply('claim',0n,DAY)).rewardOut,300n*1000000n);
  // Re-initialization at a later time must not reset the campaign.
  reject('duplicate-bootstrap',sponsor,boot(sponsor));check();
  assert.equal((await apply('requestExit',0n,DAY)).readyAt,8n*DAY);
  at(8n*DAY-1n);reject('one-second-early-exit',user,action('exit',0n));
  const out=await apply('exit',0n,8n*DAY);
  assert.equal(out.principalOut,LIMITS.minimum);assert.equal(out.rewardOut,2100n*1000000n);
  assert.equal(userTokens,userInitial+2400n*1000000n);
  reject('reset-closed-wallet',user,create(user));
  await apply('deposit',1n,8n*DAY,LIMITS.walletCap);
  const accepted=evidence.filter(e=>e.kind==='accepted').length,rejected=evidence.length-accepted;
  assert.equal(accepted,7);assert.equal(rejected,10);
  writeFileSync(report,JSON.stringify(JSON.parse(json({schema:1,scope:'unsigned local V2 synthetic bootstrap/funding/wallet lifecycle',
    elfSha256:digest,elfBytes:elf.length,accepted,rejected,reserveRaw:LIMITS.budget,bootstrapCpiCount:bootstrapWants.length,
    evidence,productionExecutableVerified:false,mainnetDeploymentApproved:false})),null,2)+'\n');
  console.log('V2 actual lifecycle:',accepted,'accepted,',rejected,'rejected; exact atomic bootstrap, funding and wallet lifecycle matched.');
});
