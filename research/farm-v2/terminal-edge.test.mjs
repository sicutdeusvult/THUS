// Actual isolated synthetic V2 terminal recovery, against the reproduced
// SBF artifact. No real mint, program deployment, wallet key or RPC.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,Transaction,TransactionInstruction,ComputeBudgetProgram,SystemProgram} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID,createTransferCheckedInstruction,createAssociatedTokenAccountInstruction} from '@solana/spl-token';
import {startBank,svmMissing} from '../../tests/helpers/bank.mjs';
import {mintData,tokenData} from '../farm-spl/fixtures.mjs';
import {LIMITS,initialWalletCampaign,transition} from '../farm-release/wallet-exit-policy.mjs';
import {proposeRecovery} from '../farm-release/unused-reward-proposal.mjs';
const START=1800009876,END=LIMITS.duration,DELAY=LIMITS.delay;
const program=new PublicKey(Buffer.alloc(32,10)),mint=new PublicKey('11111111111111111111111111111112');
const treasuryOwner=new PublicKey('SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD');
const token=TOKEN_PROGRAM_ID,system=SystemProgram.programId;
const key=k=>k.toBase58(),sha=b=>createHash('sha256').update(b).digest('hex');
const derive=(seeds,p=program)=>PublicKey.findProgramAddressSync(seeds,p)[0];
const farm=derive([Buffer.from('farm-v2'),mint.toBuffer()]);
const authority=derive([Buffer.from('authority-v2'),farm.toBuffer()]);
const principal=derive([Buffer.from('principal-v2'),farm.toBuffer()]);
const rewards=derive([Buffer.from('reward-v2'),farm.toBuffer()]);
const wallet=k=>derive([Buffer.from('wallet-v2'),farm.toBuffer(),k.publicKey.toBuffer()]);
const ata=k=>derive([k.toBuffer(),token.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID);
const recipient=ata(treasuryOwner);
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isWritable,isSigner});
const json=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?String(v):v);
function farmBytes(s,closed=null){
  const b=Buffer.alloc(80);b.write(closed?'THUSCLS3':'THUSFRM3');
  [closed?.at??s.now,s.next,s.principal,closed?.recovered??s.free,s.reserved,s.paid].forEach((v,i)=>b.writeBigUInt64LE(v,8+8*i));
  b.writeBigUInt64LE(s.exposure&((1n<<64n)-1n),56);b.writeBigUInt64LE(s.exposure>>64n,64);
  b.writeBigUInt64LE(BigInt(START),72);
  return b;
}
const bytes=a=>Buffer.from(a.data[0],'base64');
test('V2 actual SBF: terminal reward-only recovery, persistent close, late users and atomic rollback',{timeout:240000},async()=>{
  const artifact=process.env.THUS_FARM_SBF_FILE,digest=process.env.THUS_FARM_SBF_SHA256;
  const report=process.env.THUS_FARM_V2_TERMINAL_EDGE_REPORT;
  assert.ok(artifact&&report&&/^[a-f0-9]{64}$/.test(digest||''));
  const elf=readFileSync(artifact);assert.equal(elf.subarray(0,4).toString('hex'),'7f454c46');assert.equal(sha(elf),digest);
  assert.equal(svmMissing(),'','pinned local LiteSVM required');
  const config=JSON.parse(readFileSync(new URL('../farm-release/treasury-recovery-config.json',import.meta.url)));
  assert.equal(config.treasuryOwner,key(treasuryOwner));assert.equal(config.recipientFixed,true);
  assert.equal(config.recoveryDevelopmentApproved,true);assert.equal(config.mainnetDeploymentApproved,false);assert.equal(config.fundingApproved,false);
  assert.notEqual(key(recipient),'Fw8B6zYswVJ61pWkjYZmSXw25MNXaSXuK3P5x9DFQphh','synthetic mint, not real THUS ATA');
  const results=[];
  for(const scenario of ['empty-existing-recipient','empty-missing-recipient','late-user']){
    const withUser=scenario==='late-user',missingRecipient=scenario==='empty-missing-recipient';
    const bank=startBank({slot:10,now:START-60});bank.svm.addProgramFromFile(key(program),artifact);
    const sponsor=Keypair.fromSeed(Buffer.alloc(32,61)),user=Keypair.fromSeed(Buffer.alloc(32,62)),fee=Keypair.fromSeed(Buffer.alloc(32,63));
    for(const k of [sponsor,user,fee])bank.fund(k.publicKey,10);
    bank.fund(treasuryOwner,1); // synthetic local SOL only; no treasury key
    // Only synthetic genesis mint/user balances; actual bootstrap creates
    // both vaults and the Farm. The treasury ATA is created by real local CPI.
    const sponsorInitial=LIMITS.budget+18n,userInitial=LIMITS.walletCap,supply=sponsorInitial+userInitial;
    const set=(address,owner,data,lamports=10000000n)=>bank.svm.setAccount({address:key(address),programAddress:key(owner),data,lamports,executable:false,space:BigInt(data.length)});
    const m=mintData(supply);m[44]=6;set(mint,token,m);
    const sa=ata(sponsor.publicKey),ua=ata(user.publicKey),w=wallet(user);
    set(sa,token,tokenData(key(sponsor.publicKey),sponsorInitial,key(mint)));
    set(ua,token,tokenData(key(user.publicKey),userInitial,key(mint)));
    for(const k of [farm,authority,principal,rewards,w,recipient])assert.equal(bank.acct(key(k)),null);
    const tx=(...ins)=>new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({units:400000}),...ins);
    const send=async(ixs,signers=[])=>{bank.ahead(0);const sig=await bank.send(tx(...ixs),[fee,...signers]);return bank.history.get(sig);};
    const rent=bank.svm.minimumBalanceForRentExemption(0n);
    await send([SystemProgram.transfer({fromPubkey:fee.publicKey,toPubkey:authority,lamports:Number(rent)})]);
    const boot=new TransactionInstruction({programId:program,data:Buffer.from([0]),
      keys:[meta(sponsor.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),
        meta(principal,true),meta(rewards,true),meta(sa,true),meta(token),meta(system)]});
    bank.ahead(60);assert.equal(bank.time(),START);
    await send([boot],[sponsor]);
    let s=initialWalletCampaign();
    assert.deepEqual(bytes(bank.acct(key(farm))),farmBytes(s));
    // Uncredited donations made by actual SPL transfers, not state injection.
    await send([createTransferCheckedInstruction(sa,mint,principal,sponsor.publicKey,7n,6,[],token),
      createTransferCheckedInstruction(sa,mint,rewards,sponsor.publicKey,11n,6,[],token)],[sponsor]);
    const tracked=[farm,authority,mint,principal,rewards,recipient,sa,ua,w,wallet(sponsor),sponsor.publicKey,user.publicKey,treasuryOwner].map(key);
    assert.equal(new Set(tracked).size,tracked.length);
    const snapshot=()=>tracked.map(k=>bank.acct(k));
    const stateHash=()=>sha(Buffer.from(json(snapshot())));
    const at=t=>{const d=Number(t)-(bank.time()-START);assert.ok(d>=0);bank.ahead(d);assert.equal(bank.time()-START,Number(t));};
    const recover=(dest=recipient,principalWritable=false,data=Buffer.from([6]))=>new TransactionInstruction({
      programId:program,keys:[meta(fee.publicKey,false,true),meta(farm,true),meta(authority),meta(mint),meta(principal,principalWritable),
        meta(rewards,true),meta(dest,true),meta(token)],data});
    const evidence=[];
    const reject=(label,ixs,signers=[],cpiCount=0)=>{
      bank.ahead(0);const before=snapshot(),pre=stateHash();
      const tr=tx(...ixs);tr.feePayer=fee.publicKey;tr.recentBlockhash=bank.svm.latestBlockhash();tr.sign(fee,...signers);
      const r=bank.rpc({jsonrpc:'2.0',id:1,method:'sendTransaction',params:[tr.serialize().toString('base64'),{encoding:'base64',skipPreflight:true}]});
      assert.equal(r.error?.code,-32002,label);
      const logs=r.error.data.logs;
      assert.equal(logs.filter(l=>l==='Program '+key(program)+' invoke [1]').length,cpiCount?2:1,label);
      assert.equal(logs.filter(l=>l.startsWith('Program '+key(system)+' invoke')).length,0,label);
      const errors=logs.filter(l=>l.startsWith('Program '+key(program)+' failed:'));
      assert.equal(errors.length,1,label);assert.match(errors[0],/invalid program argument|invalid argument/i);
      assert.equal(logs.filter(l=>l==='Program '+key(program)+' success').length,cpiCount,label);
      assert.equal(logs.filter(l=>l.startsWith('Program '+key(token)+' invoke')).length,cpiCount,label);
      assert.equal(logs.filter(l=>l==='Program '+key(token)+' success').length,cpiCount,label);
      assert.deepEqual(snapshot(),before,label);assert.equal(stateHash(),pre);
      evidence.push({kind:'rejected',label,at:bank.time()-START,cpiCount,preStateSha256:pre,postStateSha256:stateHash()});
    };
    const create=new TransactionInstruction({programId:program,data:Buffer.from([5]),
      keys:[meta(user.publicKey,true,true),meta(farm),meta(w,true),meta(system)]});
    const tags={deposit:1,claim:2,requestExit:3,exit:4};
    const action=(kind,id,n=0n)=>new TransactionInstruction({programId:program,
      keys:[meta(user.publicKey,true,true),meta(farm,true),meta(authority),meta(mint),meta(principal,true),
        meta(rewards,true),meta(ua,true),meta(token),meta(w,true)],
      data:Buffer.concat([Buffer.from([tags[kind]]),le(id),...(kind==='deposit'?[le(n)]:[])])});
    const apply=async(kind,t,n=0n)=>{
      at(t);const pred=transition(s,{kind,wallet:key(user.publicKey),id:'0',at:String(t),amount:String(n),signed:true});
      await send([action(kind,0n,n)],[user]);s=pred.state;assert.deepEqual(bytes(bank.acct(key(farm))),farmBytes(s));
      assert.equal(bytes(bank.acct(key(principal))).readBigUInt64LE(64),s.principal+7n);
      assert.equal(bytes(bank.acct(key(rewards))).readBigUInt64LE(64),s.free+s.reserved+11n);
      return pred.receipt;
    };
    const createRecipient=async()=>{
      assert.equal(bank.acct(key(recipient)),null);
      const before=snapshot();
      await send([createAssociatedTokenAccountInstruction(fee.publicKey,recipient,treasuryOwner,mint,token,ASSOCIATED_TOKEN_PROGRAM_ID)]);
      const actual=bank.acct(key(recipient));assert.ok(actual);
      assert.equal(actual.owner,key(token));assert.equal(actual.executable,false);assert.equal(actual.space,165);
      assert.ok(BigInt(actual.lamports)>=bank.svm.minimumBalanceForRentExemption(165n));
      assert.deepEqual(bytes(actual),tokenData(key(treasuryOwner),0n,key(mint)));
      before[5]=actual;assert.deepEqual(snapshot(),before,'ATA creation changes only the destination among tracked accounts');
      evidence.push({kind:'recipient-created',at:bank.time()-START,treasurySignerUsed:false});
    };
    at(0n);
    // Create a valid empty wallet even in the zero-deposit cases, so the
    // later deposit rejection cannot be caused by a missing wallet.
    await send([create],[user]);
    if(withUser)await apply('deposit',0n,LIMITS.minimum);
    if(!missingRecipient){
      await createRecipient();
      at(END-1n);reject('before-campaign-end',[recover()]);
    }
    at(END);
    if(withUser){
      reject('active-principal-and-reserved-rewards',[recover()]);
      await apply('claim',END);
      assert.equal(s.reserved,0n);assert.equal(s.principal,LIMITS.minimum);
      reject('fully-claimed-but-active-principal',[recover()]);
      await apply('requestExit',END);
      at(END+DELAY-1n);reject('exit-delay-not-complete',[action('exit',0n)],[user]);
      reject('recovery-while-exit-pending',[recover()]);
      await apply('exit',END+DELAY);
      assert.equal(s.principal,0n);assert.equal(s.reserved,0n);
      assert.equal(bytes(bank.acct(key(w)))[40],0,'actual wallet tombstone');
      assert.equal(bytes(bank.acct(key(ua))).readBigUInt64LE(64),userInitial+s.paid);
    }
    assert.equal(s.principal,0n);assert.equal(s.reserved,0n);
    if(missingRecipient){
      // Isolated absence gate: campaign ended and every liability is zero.
      assert.equal(bank.acct(key(recipient)),null);
      reject('recipient-not-yet-created',[recover()]);await createRecipient();
    }
    assert.deepEqual(bytes(bank.acct(key(recipient))),tokenData(key(treasuryOwner),0n,key(mint)));
    reject('substituted-valid-user-ATA',[recover(ua)]);
    reject('principal-must-be-read-only',[recover(recipient,true)]);
    reject('no-caller-amount',[recover(recipient,false,Buffer.from([6,0]))]);
    // The first recovery actually executes one SPL CPI. The second fails
    // on terminal bytes, and the entire transaction rolls back.
    reject('compound-recovery-replay-rolls-back-first-CPI',[recover(),recover()],[],1);
    const time=BigInt(bank.time()-START);
    const terms={treasuryOwner:key(treasuryOwner),treasuryTokenAccount:key(recipient),mint:key(mint)};
    const quote=proposeRecovery(s,false,time,terms,{
      principalVault:{address:key(principal),mint:key(mint),balance:7n,canonicalSafeVault:true},
      rewardVault:{address:key(rewards),mint:key(mint),balance:s.free+11n,canonicalSafeVault:true},
      recipient:{address:key(recipient),owner:key(treasuryOwner),mint:key(mint),balance:0n,
        legacyInitializedNonNative:true,delegate:null,closeAuthority:null}});
    assert.equal(quote.recovered,withUser?LIMITS.budget-109500n*1000000n:LIMITS.budget);
    const before=snapshot(),pre=stateHash(),receipt=await send([recover()]);
    assert.ok(receipt&&receipt.units>0);
    const idx=receipt.top.findIndex(v=>v.programId===key(program));assert.ok(idx>=0);
    assert.equal(receipt.inner.length,1);assert.equal(receipt.inner[0].index,idx);
    const legs=receipt.inner[0].instructions;assert.equal(legs.length,1);
    const want=createTransferCheckedInstruction(rewards,mint,recipient,authority,quote.transferRaw,6,[],token);
    assert.equal(legs[0].programId,key(token));assert.equal(legs[0].stackHeight,2);
    assert.deepEqual(legs[0].accounts,want.keys.map(m=>key(m.pubkey)));
    assert.deepEqual(Buffer.from(bs58.decode(legs[0].data)),Buffer.from(want.data));
    // Compare every tracked account, preserving all metadata and exact
    // bytes except the 80-byte terminal state and two token balances.
    const expected=structuredClone(before);
    expected[0].data[0]=farmBytes(s,quote).toString('base64');
    expected[4].data[0]=tokenData(key(authority),11n,key(mint)).toString('base64');
    expected[5].data[0]=tokenData(key(treasuryOwner),quote.transferRaw,key(mint)).toString('base64');
    assert.deepEqual(snapshot(),expected);
    assert.equal(s.paid+quote.recovered,LIMITS.budget);
    assert.equal(bytes(bank.acct(key(principal))).readBigUInt64LE(64),7n);
    assert.equal(bytes(bank.acct(key(rewards))).readBigUInt64LE(64),11n);
    evidence.push({kind:'accepted',label:'terminal-recovery',at:time,computeUnits:receipt.units,cpiCount:1,
      paid:s.paid,recovered:quote.recovered,preStateSha256:pre,postStateSha256:stateHash()});
    reject('persisted-terminal-replay',[recover()]);
    reject('terminal-no-bootstrap',[boot],[sponsor]);
    assert.equal(bank.acct(key(wallet(sponsor))),null);
    const newWallet=new TransactionInstruction({programId:program,data:Buffer.from([5]),
      keys:[meta(sponsor.publicKey,true,true),meta(farm),meta(wallet(sponsor),true),meta(system)]});
    reject('terminal-no-wallet-creation',[newWallet],[sponsor]);
    reject('terminal-no-deposit',[action('deposit',s.next,LIMITS.minimum)],[user]);
    if(withUser){
      reject('terminal-no-claim',[action('claim',0n)],[user]);
      reject('terminal-no-exit',[action('exit',0n)],[user]);
    }
    assert.equal(evidence.filter(e=>e.kind==='accepted').length,1);
    assert.equal(evidence.filter(e=>e.kind==='recipient-created').length,1);
    assert.ok(evidence.filter(e=>e.kind==='rejected').every(e=>e.preStateSha256===e.postStateSha256));
    results.push({scenario,withUser,paid:s.paid,recovered:quote.recovered,principalDonation:7n,rewardDonation:11n,evidence});
  }
  assert.equal(results.length,3);
  writeFileSync(report,json({schema:1,scope:'actual local synthetic SBF terminal recovery, not mainnet or independent audit',
    elfSha256:digest,treasuryOwner:key(treasuryOwner),syntheticRecipient:key(recipient),results})+'\n',{flag:'wx'});
  console.log('V2 terminal edge recovery: 3 actual successful terminal transfers; zero deposits with existing/missing recipient and fully claimed late-user exit, fixed PDA signer, persisted terminal marker and compound CPI rollback verified.');
});
