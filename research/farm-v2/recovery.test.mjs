// Actual V2 recovery witnesses with fully funded synthetic genesis only.
// Real local SPL/ATA repairs; no injected financial repair after deposit.
// Deliberate Clock fault injection is test-only and preserves slot monotonicity.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,AuthorityType,
  createTransferCheckedInstruction,createCloseAccountInstruction,createAssociatedTokenAccountInstruction,
  createApproveInstruction,createRevokeInstruction,createSetAuthorityInstruction} from '@solana/spl-token';
import {startBank,svmMissing,SVM_DIR} from '../../tests/helpers/bank.mjs';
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
test('V2 actual local SBF: withdrawal recovery, clock regression, compute retry and compound rollback',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const report=process.env.THUS_FARM_V2_RECOVERY_REPORT;
  assert.ok(artifact&&report&&/^[a-f0-9]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');assert.equal(sha(elf),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const bank=startBank({slot:10,now:START});
  bank.svm.addProgramFromFile(program.toBase58(),artifact);
  const a=Keypair.fromSeed(Buffer.alloc(32,21)),b=Keypair.fromSeed(Buffer.alloc(32,22)),fee=Keypair.fromSeed(Buffer.alloc(32,23));
  const owners=[a,b];for(const k of [...owners,fee])bank.fund(k.publicKey,10);
  let s=initialWalletCampaign();
  const expectedWallet=new Map(),initialUser=LIMITS.minimum,supply=LIMITS.budget+2n*initialUser;
  const ataRent=new Map(owners.map(k=>[ata(k).toBase58(),10000000]));
  const inactive=new Map(owners.map(k=>[ata(k).toBase58(),Buffer.alloc(64)]));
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
    for(const [k,n] of balances){
      const data=tokenData(tokOwners.get(k),n,mint.toBase58()),payload=inactive.get(k);
      if(payload){payload.subarray(0,32).copy(data,76);payload.subarray(32).copy(data,133);}
      exact(k,token.toBase58(),data,ataRent.get(k)??10000000);
    }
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
    at(t);bank.ahead(0);const pred=transition(s,event(kind,k,id,t,n)),r=pred.receipt,pre=stateHash();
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
  const reject=(label,k,instruction,t,clean=true,sign=true)=>{
    at(t);bank.ahead(0);const before=snapshot(),pre=stateHash();
    const tr=tx(instruction);tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();
    if(sign)tr.sign(fee,k);else tr.sign(fee);
    const result=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(result.error?.code,-32002,label);
    const logs=result.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${program.toBase58()} invoke [1]`).length,1,label);
    const errors=logs.filter(l=>l.startsWith(`Program ${program.toBase58()} failed:`));
    assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l.startsWith(`Program ${token.toBase58()} invoke`)).length,0,label);
    assert.deepEqual(snapshot(),before,label);assert.equal(stateHash(),pre);if(clean)check();
    evidence.push({kind:'rejection',label,at:t,preStateSha256:pre,postStateSha256:stateHash(),error:errors[0]});
  };

  const key=k=>k.toBase58(),U=1000000n;
  const raw=k=>Buffer.from(bank.acct(key(k)).data[0],'base64');
  // Genuine local SPL/ATA instructions. Only the affected ATA may change
  // among protected accounts; the separate fee payer funds rent or fees.
  const repair=async(label,k,instruction,signers)=>{
    bank.ahead(0);
    const address=key(ata(k));
    const other=()=>addresses.filter(x=>x!==address).map(x=>bank.acct(x));
    const before=other(),pre=stateHash();
    const sig=await bank.send(tx(instruction),signers),receipt=bank.history.get(sig);
    assert.ok(receipt&&receipt.units>0,label);
    assert.ok(receipt.logs.some(x=>x===`Program ${key(instruction.programId)} success`),label);
    assert.deepEqual(other(),before,label+' changed protected non-ATA state');
    evidence.push({kind:'repair',label,at:bank.time()-START,program:key(instruction.programId),
      instructionHex:Buffer.from(instruction.data).toString('hex'),computeUnits:receipt.units,
      preStateSha256:pre,postStateSha256:stateHash()});
  };
  const cleanAta=k=>{
    const address=key(ata(k)),account=bank.acct(address);
    assert.ok(account&&account.owner===key(token)&&!account.executable&&account.space===165);
    assert.ok(BigInt(account.lamports)>=bank.svm.minimumBalanceForRentExemption(165n));
    const actual=raw(ata(k)),expected=tokenData(key(k.publicKey),balances.get(address),key(mint));
    // Legacy SPL may preserve the inactive COption key payload. Verify
    // None tags, zero delegation, amount and every other byte; preserve
    // the observed inactive payloads in subsequent exact comparisons.
    actual.subarray(76,108).copy(expected,76);actual.subarray(133,165).copy(expected,133);
    assert.deepEqual(actual,expected);
    inactive.set(address,Buffer.concat([actual.subarray(76,108),actual.subarray(133,165)]));
    ataRent.set(address,account.lamports);check();
  };
  const modelEligible=(k,id,t)=>assert.doesNotThrow(()=>transition(s,event('exit',k,id,t)));
  check();
  await apply('deposit',a,0n,0n,LIMITS.minimum);
  await apply('deposit',b,1n,0n,LIMITS.minimum);
  assert.equal((await apply('requestExit',a,0n,DAY)).readyAt,8n*DAY);
  assert.equal((await apply('requestExit',b,1n,DAY)).readyAt,8n*DAY);
  assert.equal((await apply('claim',b,1n,DAY)).rewardOut,300n*U);
  assert.equal(balances.get(key(ata(a))),0n);
  at(2n*DAY);
  await repair('close-empty-ata',a,createCloseAccountInstruction(ata(a),fee.publicKey,a.publicKey,[],token),[fee,a]);
  const missing=bank.acct(key(ata(a)));
  assert.ok(missing===null||(missing.lamports===0&&missing.owner===system&&missing.space===0));
  modelEligible(a,0n,8n*DAY);
  reject('missing-ata-after-deadline',a,ix('exit',a,0n),8n*DAY,false);
  await repair('recreate-canonical-ata',a,createAssociatedTokenAccountInstruction(fee.publicKey,ata(a),a.publicKey,mint,token,ASSOCIATED_TOKEN_PROGRAM_ID),[fee]);
  cleanAta(a);
  const aout=await apply('exit',a,0n,8n*DAY);
  assert.equal(aout.principalOut,LIMITS.minimum);assert.equal(aout.rewardOut,2400n*U);

  // The second position is eligible too, but the ATA must be restored
  // to the supported legacy layout before its principal can be paid.
  await repair('approve-delegate',b,createApproveInstruction(ata(b),fee.publicKey,b.publicKey,1n,[],token),[fee,b]);
  let actual=raw(ata(b));
  assert.equal(actual.readUInt32LE(72),1);assert.deepEqual(actual.subarray(76,108),fee.publicKey.toBuffer());
  assert.equal(actual.readBigUInt64LE(121),1n);
  modelEligible(b,1n,8n*DAY);
  reject('active-delegate-blocks-exit',b,ix('exit',b,1n),8n*DAY,false);
  await repair('revoke-delegate',b,createRevokeInstruction(ata(b),b.publicKey,[],token),[fee,b]);
  cleanAta(b);
  await repair('set-close-authority',b,createSetAuthorityInstruction(ata(b),b.publicKey,AuthorityType.CloseAccount,fee.publicKey,[],token),[fee,b]);
  actual=raw(ata(b));assert.equal(actual.readUInt32LE(129),1);
  assert.deepEqual(actual.subarray(133,165),fee.publicKey.toBuffer());
  modelEligible(b,1n,8n*DAY);
  reject('close-authority-blocks-exit',b,ix('exit',b,1n),8n*DAY,false);
  await repair('remove-close-authority',b,createSetAuthorityInstruction(ata(b),fee.publicKey,AuthorityType.CloseAccount,null,[],token),[fee]);
  cleanAta(b);

  assert.equal((await apply('claim',b,1n,9n*DAY)).rewardOut,2400n*U);
  // Inject only a timestamp regression, while advancing slot. The
  // request is already ready at 8 days, so the sole model reason for
  // rejection at 9 days minus one second is global time regression.
  const {Clock}=createRequire(join(SVM_DIR,'package.json'))('litesvm');
  const clockAt=t=>{
    const c=bank.svm.getClock();
    bank.svm.setClock(new Clock(c.slot+1n,c.epochStartTimestamp,c.epoch,c.leaderScheduleEpoch,BigInt(START)+t));
    bank.svm.expireBlockhash();assert.equal(bank.time()-START,Number(t));
  };
  const slotBefore=bank.slot();
  clockAt(9n*DAY-1n);assert.ok(bank.slot()>slotBefore);
  assert.throws(()=>transition(s,event('exit',b,1n,9n*DAY-1n)),/regressed time/);
  reject('regressed-clock-after-deadline',b,ix('exit',b,1n),9n*DAY-1n);
  clockAt(9n*DAY);
  modelEligible(b,1n,9n*DAY);
  assert.equal(s.principal,LIMITS.minimum);

  // Eligible exit under deliberately insufficient compute. Require the
  // actual Farm invocation and exhaustion, not a preflight/RPC failure.
  at(10n*DAY);modelEligible(b,1n,10n*DAY);
  {
    bank.ahead(0);const before=snapshot(),pre=stateHash(),units=10000;
    const tr=new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units}),ix('exit',b,1n));
    tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();tr.sign(fee,b);
    const result=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(result.error?.code,-32002);
    const logs=result.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${key(program)} invoke [1]`).length,1);
    const errors=logs.filter(l=>l.startsWith(`Program ${key(program)} failed:`));
    assert.equal(errors.length,1);assert.match(errors[0],/compute|computational|CUs|budget/i);
    assert.deepEqual(snapshot(),before);assert.equal(stateHash(),pre);check();
    evidence.push({kind:'rejection',label:'compute-exhaustion',at:10n*DAY,units,error:errors[0],
      successfulTokenCpis:logs.filter(l=>l===`Program ${key(token)} success`).length,
      preStateSha256:pre,postStateSha256:stateHash()});
  }
  // Real transaction rollback after both principal and unpaid reward CPI
  // legs have succeeded, because the next instruction repeats the exit.
  // This is transaction-level rollback, not a second-CPI fault witness.
  {
    bank.ahead(0);const before=snapshot(),pre=stateHash();
    const tr=tx(ix('exit',b,1n),ix('exit',b,1n));
    tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();tr.sign(fee,b);
    const result=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
    assert.equal(result.error?.code,-32002);
    const logs=result.error.data.logs;
    assert.equal(logs.filter(l=>l===`Program ${key(program)} invoke [1]`).length,2);
    assert.equal(logs.filter(l=>l===`Program ${key(program)} success`).length,1);
    const errors=logs.filter(l=>l.startsWith(`Program ${key(program)} failed:`));
    assert.equal(errors.length,1);assert.match(errors[0],/invalid program argument|invalid argument/i);
    assert.equal(logs.filter(l=>l===`Program ${key(token)} success`).length,2);
    assert.deepEqual(snapshot(),before);assert.equal(stateHash(),pre);check();
    evidence.push({kind:'rejection',label:'compound-exit-rollback',at:10n*DAY,successfulTokenCpis:2,
      error:errors[0],preStateSha256:pre,postStateSha256:stateHash()});
  }
  const bout=await apply('exit',b,1n,10n*DAY);
  assert.equal(bout.principalOut,LIMITS.minimum);assert.equal(bout.rewardOut,300n*U);
  assert.equal(s.principal,0n);assert.equal(s.reserved,0n);assert.equal(s.paid,5400n*U);
  assert.equal(s.free,LIMITS.budget-s.paid);
  assert.equal(balances.get(key(ata(a))),initialUser+2400n*U);
  assert.equal(balances.get(key(ata(b))),initialUser+3000n*U);
  check();
  const rejected=evidence.filter(x=>x.kind==='rejection'),repairs=evidence.filter(x=>x.kind==='repair');
  const accepted=evidence.length-rejected.length-repairs.length;
  assert.equal(accepted,8);assert.equal(rejected.length,6);assert.equal(repairs.length,6);
  for(const r of rejected)assert.equal(r.preStateSha256,r.postStateSha256);
  const result={schema:1,scope:'unsigned bounded V2 local recovery and clock-fault witnesses, not universal withdrawal liveness',
    elfSha256:digest,elfBytes:elf.length,suiteSha256:sha(readFileSync(new URL(import.meta.url))),
    accepted,rejected:rejected.length,repairs:repairs.length,finalPrincipalRaw:s.principal,
    finalPaidRaw:s.paid,finalRewardVaultRaw:s.free+s.reserved,allRejectedStatesUnchanged:true,
    evidence,productionExecutableVerified:false,mainnetDeploymentApproved:false};
  writeFileSync(report,JSON.stringify(JSON.parse(stringify(result)),null,2)+'\n');
  console.log('V2 actual withdrawal recovery:',accepted,'accepted,',rejected.length,'rejected,',repairs.length,'real SPL/ATA repair instructions; principal and accrued rewards redeemed.');
});
