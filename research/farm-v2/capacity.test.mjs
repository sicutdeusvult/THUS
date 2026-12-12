// Full-capacity actual local SBF campaign. Only synthetic mint, SOL,
// sponsor and user ATAs are genesis inputs. All Farm/vault/wallet state
// must be created by actual instructions. No external RPC or live funds.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,createTransferCheckedInstruction,createInitializeAccount3Instruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {LIMITS,initialWalletCampaign,transition,check as checkModel} from '../farm-release/wallet-exit-policy.mjs';

const U=1000000n,DAY=86400n,WEEK=7n*DAY,END=365n*DAY,START=1800000000;
const key=k=>k.toBase58(),sha=b=>createHash('sha256').update(b).digest('hex');
const json=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?String(v):v);
const program=new PublicKey(Buffer.alloc(32,10)),mint=new PublicKey('11111111111111111111111111111112');
const token=TOKEN_PROGRAM_ID,system=SystemProgram.programId;
const treasury=new PublicKey('SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD');
const derive=(seeds,p=program)=>PublicKey.findProgramAddressSync(seeds,p)[0];
const farm=derive([Buffer.from('farm-v2'),mint.toBuffer()]);
const authority=derive([Buffer.from('authority-v2'),farm.toBuffer()]);
const principal=derive([Buffer.from('principal-v2'),farm.toBuffer()]);
const rewards=derive([Buffer.from('reward-v2'),farm.toBuffer()]);
const wallet=k=>derive([Buffer.from('wallet-v2'),farm.toBuffer(),k.publicKey.toBuffer()]);
const ata=k=>derive([k.publicKey.toBuffer(),token.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID);
const treasuryAta=derive([treasury.toBuffer(),token.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID);
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isWritable,isSigner});
const synthetic=id=>Keypair.fromSeed(createHash('sha256').update('THUS V2 full-capacity local fixture '+id).digest());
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

test('actual V2 SBF full-capacity campaign: 328 active wallets, claims, delayed rotation and exact annual reserve',{timeout:600000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const report=process.env.THUS_FARM_V2_CAPACITY_REPORT,terminalReport=process.env.THUS_FARM_V2_TERMINAL_REPORT;
  assert.ok(terminalReport,'mandatory terminal evidence path');
  assert.ok(artifact&&report&&/^[a-f0-9]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');assert.equal(sha(elf),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  assert.equal(LIMITS.cap,164000000n*U);assert.equal(LIMITS.walletCap,500000n*U);
  assert.equal(LIMITS.budget,60000000n*U);assert.equal(LIMITS.margin,140000n*U);
  const N=328;assert.equal(BigInt(N)*LIMITS.walletCap,LIMITS.cap);
  const bank=startBank({slot:10,now:START-60});bank.svm.addProgramFromFile(key(program),artifact);
  const sponsor=synthetic('sponsor'),fee=synthetic('fee');
  const users=Array.from({length:N+1},(_,i)=>synthetic('wallet-'+i));
  const records=users.map(k=>({k,key:key(k.publicKey),wallet:wallet(k),ata:ata(k),sol:1000000000n,
    tokens:LIMITS.walletCap,bytes:null}));
  const rent=n=>bank.svm.minimumBalanceForRentExemption(BigInt(n));
  const set=(address,owner,data,lamports=10000000n)=>bank.svm.setAccount({address:key(address),programAddress:key(owner),data,lamports,executable:false,space:BigInt(data.length)});
  const supply=LIMITS.budget+BigInt(N+1)*LIMITS.walletCap;
  const m=mintData(supply);m[44]=6;set(mint,token,m);
  bank.fund(sponsor.publicKey,10);bank.fund(fee.publicKey,10);
  set(ata(sponsor),token,tokenData(key(sponsor.publicKey),LIMITS.budget,key(mint)));
  set(treasuryAta,token,tokenData(key(treasury),0n,key(mint))); // synthetic mint only
  for(const v of records){bank.fund(v.k.publicKey,1);set(v.ata,token,tokenData(v.key,v.tokens,key(mint)));}
  const common=[farm,authority,mint,principal,rewards,sponsor.publicKey,ata(sponsor)];
  const tracked=[...common,...records.flatMap(v=>[v.k.publicKey,v.ata,v.wallet])].map(key);
  assert.equal(new Set(tracked).size,tracked.length);
  for(const k of [farm,authority,principal,rewards,...records.map(v=>v.wallet)])assert.equal(bank.acct(key(k)),null);
  // Same actual harmless authority prefunding as the existing lifecycle fixture.
  await bank.send(new Transaction().add(SystemProgram.transfer({fromPubkey:fee.publicKey,toPubkey:authority,lamports:Number(rent(0))})),[fee]);
  const allSnapshot=()=>tracked.map(k=>bank.acct(k));
  const fullHash=()=>sha(Buffer.from(json(allSnapshot())));
  // Preserve the original capacity evidence scope and counters. The
  // separate terminal report additionally protects the fixed recipient.
  assert.ok(!tracked.includes(key(treasuryAta)));
  const terminalKeys=[...tracked,key(treasuryAta)];
  const terminalSnapshot=()=>terminalKeys.map(k=>bank.acct(k));
  const terminalHash=()=>sha(Buffer.from(json(terminalSnapshot())));
  const terminalEvidence=[];
  const touchedHash=v=>sha(Buffer.from(json([...common,...(v?[v.k.publicKey,v.ata,v.wallet]:[])].map(k=>bank.acct(key(k))))));
  const tx=(...ins)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ins);
  const boot=new TransactionInstruction({programId:program,data:Buffer.from([0]),
    keys:[meta(sponsor.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal,true),meta(rewards,true),meta(ata(sponsor),true),meta(token),meta(system)]});
  const create=v=>new TransactionInstruction({programId:program,data:Buffer.from([5]),
    keys:[meta(v.k.publicKey,true,true),meta(farm),meta(v.wallet,true),meta(system)]});
  const terminalIx=v=>new TransactionInstruction({programId:program,data:Buffer.from([6]),
    keys:[meta(v.k.publicKey,false,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal),meta(rewards,true),meta(treasuryAta,true),meta(token)]});
  const terminalReject=(label,v,instructions,priorTokenSuccess=0,sign=true)=>{
    bank.ahead(0);const before=terminalSnapshot(),pre=terminalHash();
    const tr=tx(...instructions);tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();
    if(sign)tr.sign(fee,v.k);else tr.sign(fee);
    const r=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(r.error?.code,-32002,label);
    const logs=r.error.data.logs;
    assert.equal(logs.filter(l=>l==='Program '+key(program)+' invoke [1]').length,priorTokenSuccess?2:1,label);
    assert.equal(logs.filter(l=>l==='Program '+key(program)+' success').length,priorTokenSuccess?1:0,label);
    const errors=logs.filter(l=>l.startsWith('Program '+key(program)+' failed:'));
    assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l.startsWith('Program '+key(token)+' invoke')).length,priorTokenSuccess,label);
    assert.equal(logs.filter(l=>l==='Program '+key(token)+' success').length,priorTokenSuccess,label);
    assert.equal(logs.filter(l=>l.startsWith('Program '+key(system)+' invoke')).length,0,label);
    assert.deepEqual(terminalSnapshot(),before,label);assert.equal(terminalHash(),pre);
    terminalEvidence.push({kind:'rejection',label,at:bank.time()-START,successfulTokenCpis:priorTokenSuccess,
      preStateSha256:pre,postStateSha256:terminalHash(),error:errors[0]});
  };
  const tags={deposit:1,claim:2,requestExit:3,exit:4};
  const action=(kind,v,id,n=0n)=>new TransactionInstruction({programId:program,
    keys:[meta(v.k.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
      meta(principal,true),meta(rewards,true),meta(v.ata,true),meta(token),meta(v.wallet,true)],
    data:Buffer.concat([Buffer.from([tags[kind]]),le(id),...(kind==='deposit'?[le(n)]:[])])});
  const at=t=>{const d=Number(t)-(bank.time()-START);assert.ok(d>=0);bank.ahead(d);assert.equal(bank.time()-START,Number(t));};
  const evidence=[],checkpoints=[];
  const allocation=(payer,k,size,owner)=>[
    SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:k,lamports:Number(rent(size))}),
    SystemProgram.allocate({accountPubkey:k,space:size}),SystemProgram.assign({accountPubkey:k,programId:owner})];
  const send=async(label,k,ix,wants,v=null)=>{
    bank.ahead(0);const pre=touchedHash(v);
    const sig=await bank.send(tx(ix),[fee,k]),r=bank.history.get(sig);
    assert.ok(r&&r.units>0,label);
    const idx=r.top.findIndex(i=>i.programId===key(program));assert.ok(idx>=0);
    assert.equal(r.top.filter(i=>i.programId===key(program)).length,1);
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
    evidence.push({kind:'accepted',label,owner:key(k.publicKey),at:bank.time()-START,
      computeUnits:r.units,cpiCount:wants.length,preStateSha256:pre,postStateSha256:touchedHash(v)});
  };
  const exact=(k,owner,data,lamports)=>{
    const x=bank.acct(key(k));assert.ok(x,'missing '+key(k));assert.equal(x.owner,key(owner));
    assert.equal(x.executable,false);assert.equal(x.space,data.length);assert.equal(BigInt(x.lamports),lamports);
    assert.deepEqual(Buffer.from(x.data[0],'base64'),data,'account bytes '+key(k));
  };
  let s=initialWalletCampaign();
  const sponsorSol=10000000000n-rent(80)-2n*rent(165);
  const checkCommon=()=>{
    exact(farm,program,farmBytes(s),rent(80));exact(authority,system,Buffer.alloc(0),rent(0));
    exact(mint,token,m,10000000n);
    exact(principal,token,tokenData(key(authority),s.principal,key(mint)),rent(165));
    exact(rewards,token,tokenData(key(authority),s.free+s.reserved,key(mint)),rent(165));
    exact(ata(sponsor),token,tokenData(key(sponsor.publicKey),0n,key(mint)),10000000n);
    exact(sponsor.publicKey,system,Buffer.alloc(0),sponsorSol);
  };
  const checkUser=v=>{
    exact(v.k.publicKey,system,Buffer.alloc(0),v.sol);
    exact(v.ata,token,tokenData(v.key,v.tokens,key(mint)),10000000n);
    if(v.bytes===null)assert.equal(bank.acct(key(v.wallet)),null);
    else exact(v.wallet,program,v.bytes,rent(90));
  };
  const checkpoint=label=>{
    assert.ok(checkModel(s));checkCommon();records.forEach(checkUser);
    assert.equal(records.reduce((n,v)=>n+v.tokens,0n)+s.principal+s.free+s.reserved,supply);
    const active=records.filter(v=>v.bytes!==null&&v.bytes[40]===1);
    assert.equal(active.length,s.positions.size);
    assert.equal(active.reduce((n,v)=>n+v.bytes.readBigUInt64LE(49),0n),s.principal);
    assert.equal(active.reduce((n,v)=>n+v.bytes.readBigUInt64LE(65)-v.bytes.readBigUInt64LE(73),0n),s.reserved);
    checkpoints.push({label,at:bank.time()-START,activeWallets:active.length,principal:s.principal,
      reserved:s.reserved,free:s.free,paid:s.paid,rewardVault:s.free+s.reserved,stateSha256:fullHash()});
    console.log('V2 capacity checkpoint:',label,'wallets',active.length,'principal',String(s.principal),'paid',String(s.paid));
  };
  const event=(kind,v,id,t,n=0n)=>({kind,wallet:v.key,id:String(id),amount:String(n),at:String(t),signed:true});
  const apply=async(kind,v,id,t,n=0n)=>{
    at(t);const pred=transition(s,event(kind,v,id,t,n)),r=pred.receipt,wants=[];
    for(const [src,dst,signer,amount] of [[v.ata,principal,v.k.publicKey,r.principalIn],[principal,v.ata,authority,r.principalOut],[rewards,v.ata,authority,r.rewardOut]]){
      if(amount>0n)wants.push(createTransferCheckedInstruction(src,mint,dst,signer,amount,6,[],token));
    }
    await send(kind,v.k,action(kind,v,id,n),wants,v);
    s=pred.state;v.tokens=v.tokens-r.principalIn+r.principalOut+r.rewardOut;
    v.bytes=walletBytes(v.k,s.positions.get(id),id);
    checkCommon();checkUser(v);
    Object.assign(evidence.at(-1),{positionId:id,principalIn:r.principalIn,principalOut:r.principalOut,rewardOut:r.rewardOut,readyAt:r.readyAt});
    return r;
  };
  const reject=(label,kind,v,id,t,n,reason)=>{
    at(t);assert.throws(()=>transition(s,event(kind,v,id,t,n)),reason,label);
    const before=allSnapshot(),pre=fullHash();
    const tr=tx(action(kind,v,id,n));tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();tr.sign(fee,v.k);
    const r=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(r.error?.code,-32002,label);
    const logs=r.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${key(program)} invoke [1]`).length,1,label);
    const errors=logs.filter(l=>l.startsWith(`Program ${key(program)} failed:`));
    assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${key(token)} invoke`)||l.startsWith(`Program ${key(system)} invoke`)).length,0,label);
    assert.deepEqual(allSnapshot(),before,label);assert.equal(fullHash(),pre);
    checkCommon();checkUser(v);
    evidence.push({kind:'rejection',label,at:t,owner:v.key,positionId:id,preStateSha256:pre,postStateSha256:fullHash(),error:errors[0]});
  };
  at(0n);
  await send('bootstrap',sponsor,boot,[
    ...allocation(sponsor,farm,80,program),...allocation(sponsor,principal,165,token),...allocation(sponsor,rewards,165,token),
    createInitializeAccount3Instruction(principal,mint,authority,token),createInitializeAccount3Instruction(rewards,mint,authority,token),
    createTransferCheckedInstruction(ata(sponsor),mint,rewards,sponsor.publicKey,LIMITS.budget,6,[],token)]);
  checkpoint('funded');
  for(const v of records){
    await send('createWallet',v.k,create(v),allocation(v.k,v.wallet,90,program),v);
    v.sol-=rent(90);v.bytes=Buffer.alloc(90);checkCommon();checkUser(v);
  }
  checkpoint('all-wallets-created');
  for(let i=0;i<N;i++)await apply('deposit',records[i],BigInt(i),0n,LIMITS.walletCap);
  assert.equal(s.principal,LIMITS.cap);assert.equal(s.reserved,59860000n*U);
  checkpoint('full-capacity');
  const extra=records[N];
  reject('329th-wallet-cap','deposit',extra,BigInt(N),0n,LIMITS.minimum,/global deposit capacity/);
  for(let i=0;i<N;i++)await apply('requestExit',records[i],BigInt(i),0n);
  checkpoint('all-withdrawals-pending');
  reject('pending-capacity-not-released','deposit',extra,BigInt(N),DAY,LIMITS.minimum,/global deposit capacity/);
  for(let i=0;i<N;i++)assert.equal((await apply('claim',records[i],BigInt(i),DAY)).rewardOut,500n*U);
  assert.equal(s.paid,164000n*U);assert.equal(s.principal,LIMITS.cap);
  checkpoint('all-day-one-claims');
  reject('duplicate-day-one-claim','claim',records[0],0n,DAY,0n,/no additional accrued reward/);
  reject('early-exit','exit',records[0],0n,WEEK-1n,0n,/withdrawal waiting period/);
  for(let i=0;i<N;i++){
    const r=await apply('exit',records[i],BigInt(i),WEEK);
    assert.equal(r.principalOut,LIMITS.walletCap);assert.equal(r.rewardOut,3000n*U);
    // Capacity is reusable only after principal actually leaves. Use a
    // different owner for the first replacement and reopen all others.
    await apply('deposit',i===0?extra:records[i],BigInt(N+i),WEEK,LIMITS.walletCap);
  }
  assert.equal(s.paid,1148000n*U);assert.equal(s.principal,LIMITS.cap);
  checkpoint('rotated-at-week-one');
  reject('old-nonce-after-reopen','claim',records[1],1n,WEEK,0n,/position owner or nonce differs/);
  reject('original-wallet-cannot-bypass-refilled-cap','deposit',records[0],BigInt(2*N),WEEK,LIMITS.minimum,/global deposit capacity/);
  for(let i=0;i<N;i++)await apply('requestExit',i===0?extra:records[i],BigInt(N+i),END-WEEK);
  checkpoint('final-withdrawal-requests');
  at(END-1n);terminalReject('recovery-before-end',records[0],[terminalIx(records[0])]);
  at(END);terminalReject('recovery-with-pending-user-liabilities',records[0],[terminalIx(records[0])]);
  for(let i=0;i<N;i++){
    const r=await apply('exit',i===0?extra:records[i],BigInt(N+i),END);
    assert.equal(r.principalOut,LIMITS.walletCap);assert.equal(r.rewardOut,179000n*U);
  }
  assert.equal(s.principal,0n);assert.equal(s.reserved,0n);assert.equal(s.paid,59860000n*U);
  assert.equal(s.free,140000n*U);assert.equal(s.exposure,LIMITS.cap*END);
  checkpoint('campaign-complete');
  reject('no-deposit-after-campaign','deposit',records[0],BigInt(2*N),END,LIMITS.minimum,/campaign closed/);
  const accepted=evidence.filter(e=>e.kind==='accepted').length,rejected=evidence.length-accepted;
  assert.equal(accepted,2626);assert.equal(rejected,7);assert.equal(checkpoints.length,8);
  const out={schema:1,scope:'unsigned actual local V2 SBF full-capacity synthetic campaign, not mainnet or universal proof',
    elfSha256:digest,elfBytes:elf.length,suiteSha256:sha(readFileSync(new URL(import.meta.url))),
    modelSha256:sha(readFileSync(new URL('../farm-release/wallet-exit-policy.mjs',import.meta.url))),
    profileSha256:sha(readFileSync(new URL('../farm-release/confirmed-campaign.json',import.meta.url))),
    distinctWallets:records.length,maxActiveWallets:N,accepted,rejected,
    finalPaidRaw:s.paid,finalRewardVaultRaw:s.free+s.reserved,finalPrincipalRaw:s.principal,
    allRejectedStatesUnchanged:true,checkpoints,evidence,productionExecutableVerified:false,mainnetDeploymentApproved:false};
  writeFileSync(report,JSON.stringify(JSON.parse(json(out)),null,2)+'\n');
  console.log('V2 full-capacity runtime:',accepted,'accepted,',rejected,'rejected; payout',String(s.paid),'remaining',String(s.free));

  // The actual annual campaign finished. Now deliberately donate raw
  // units through genuine SPL instructions; neither is credited by Farm.
  const caller=records[0],beforeDonation=terminalSnapshot();
  const donations=[createTransferCheckedInstruction(caller.ata,mint,principal,caller.k.publicKey,7n,6,[],token),
    createTransferCheckedInstruction(caller.ata,mint,rewards,caller.k.publicKey,11n,6,[],token)];
  bank.ahead(0);
  const donationSig=await bank.send(tx(...donations),[fee,caller.k]);
  const donationReceipt=bank.history.get(donationSig);
  assert.ok(donationReceipt&&donationReceipt.units>0);
  assert.equal(donationReceipt.top.filter(i=>i.programId===key(token)).length,2);
  const projectAmount=(snapshot,address,amount)=>{
    const i=terminalKeys.indexOf(key(address));assert.ok(i>=0);
    const data=Buffer.from(snapshot[i].data[0],'base64');data.writeBigUInt64LE(amount,64);
    snapshot[i]={...snapshot[i],data:[data.toString('base64'),'base64']};
  };
  const expectedDonation=structuredClone(beforeDonation);
  projectAmount(expectedDonation,caller.ata,caller.tokens-18n);
  projectAmount(expectedDonation,principal,7n);
  projectAmount(expectedDonation,rewards,s.free+11n);
  assert.deepEqual(terminalSnapshot(),expectedDonation,'actual donations change only three token balances');
  terminalEvidence.push({kind:'donations',principalRaw:7n,rewardsRaw:11n,computeUnits:donationReceipt.units,
    preStateSha256:sha(Buffer.from(json(beforeDonation))),postStateSha256:terminalHash()});

  const wrong=terminalIx(caller);wrong.keys[6].pubkey=ata(sponsor);
  terminalReject('wrong-fixed-destination',caller,[wrong]);
  const writable=terminalIx(caller);writable.keys[4].isWritable=true;
  terminalReject('writable-principal-vault',caller,[writable]);
  const malformed=terminalIx(caller);malformed.data=Buffer.from([6,1]);
  terminalReject('caller-supplied-recovery-payload',caller,[malformed]);
  const unsigned=terminalIx(caller);unsigned.keys[0].isSigner=false;
  terminalReject('unsigned-recovery-caller',caller,[unsigned],0,false);
  terminalReject('compound-recovery-rollback',caller,[terminalIx(caller),terminalIx(caller)],1);

  const pre=terminalHash(),before=terminalSnapshot();
  bank.ahead(0);const sig=await bank.send(tx(terminalIx(caller)),[fee,caller.k]);
  const receipt=bank.history.get(sig);assert.ok(receipt&&receipt.units>0);
  const idx=receipt.top.findIndex(i=>i.programId===key(program));assert.ok(idx>=0);
  assert.equal(receipt.inner.length,1);assert.equal(receipt.inner[0].index,idx);
  assert.equal(receipt.inner[0].instructions.length,1);
  const got=receipt.inner[0].instructions[0];
  const want=createTransferCheckedInstruction(rewards,mint,treasuryAta,authority,s.free,6,[],token);
  assert.equal(got.programId,key(token));assert.equal(got.stackHeight,2);
  assert.deepEqual(got.accounts,want.keys.map(m=>key(m.pubkey)));
  assert.deepEqual(Buffer.from(bs58.decode(got.data)),Buffer.from(want.data));
  const terminal=farmBytes(s);terminal.write('THUSCLS3');
  const expected=structuredClone(before);
  const fi=terminalKeys.indexOf(key(farm));expected[fi]={...expected[fi],data:[terminal.toString('base64'),'base64']};
  projectAmount(expected,rewards,11n);projectAmount(expected,treasuryAta,140000n*U);
  assert.deepEqual(terminalSnapshot(),expected,'exact terminal state, CPI and every protected account');
  terminalEvidence.push({kind:'accepted',label:'terminal-recover-full-capacity-margin',at:END,
    computeUnits:receipt.units,cpiCount:1,recoveredRaw:s.free,preStateSha256:pre,postStateSha256:terminalHash()});
  terminalReject('terminal-replay',caller,[terminalIx(caller)]);
  terminalReject('closed-farm-deposit',caller,[action('deposit',caller,s.next,LIMITS.minimum)]);
  terminalReject('closed-farm-claim',caller,[action('claim',caller,0n)]);
  terminalReject('closed-farm-request',caller,[action('requestExit',caller,0n)]);
  terminalReject('closed-farm-exit',caller,[action('exit',caller,0n)]);
  terminalReject('closed-farm-bootstrap',{k:sponsor},[boot]);
  terminalReject('closed-farm-wallet-creation',records[0],[create(records[0])]);
  assert.deepEqual(terminalSnapshot(),expected);
  assert.equal(terminalEvidence.filter(e=>e.kind==='rejection').length,14);
  assert.equal(terminalEvidence.filter(e=>e.kind==='accepted').length,1);
  assert.equal(s.paid+s.free,LIMITS.budget);
  writeFileSync(terminalReport,JSON.stringify(JSON.parse(json({schema:1,
    scope:'unsigned actual local V2 synthetic terminal recovery after full-capacity campaign',
    elfSha256:digest,elfBytes:elf.length,treasuryOwner:key(treasury),syntheticMint:key(mint),
    syntheticTreasuryAta:key(treasuryAta),paidRaw:s.paid,recoveredRaw:s.free,
    principalSurplusRaw:7n,rewardSurplusRaw:11n,accepted:1,rejected:14,actualDonationTransfers:2,
    terminalStateHex:terminal.toString('hex'),allRejectedStatesUnchanged:true,evidence:terminalEvidence,
    productionExecutableVerified:false,mainnetDeploymentApproved:false,fundingApproved:false})),null,2)+'\n');
  console.log('V2 actual terminal recovery: 1 accepted, 14 rejected; paid',String(s.paid),
    'recovered',String(s.free),'principal and reward donations preserved.');
});
