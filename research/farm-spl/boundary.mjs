// Local research boundary only. No RPC, transaction submission, signing,
// private keys, live mint selection or deployment. The caller supplies the
// trusted fixture context and a modeled ledger transition, not proof of either.
import { PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';

export const FIXTURE_MINT = '11111111111111111111111111111112';
export const FIXTURE_PROGRAM = new PublicKey(Buffer.alloc(32,9)).toBase58();
export const U64_MAX = (1n<<64n)-1n;
const SCOPE='local legacy SPL fixture boundary; not an on-chain Farm program';
function require(ok, message){if(!ok)throw new Error(message);}
function amount(v,name){
  require(typeof v==='bigint'||(typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)),name+': expected exact unsigned decimal units');
  const n=BigInt(v);
  require(n>=0n&&n<=U64_MAX,name+': outside u64');
  return n;
}
function address(v,name){
  try{
    require(typeof v==='string'||v instanceof PublicKey,name+': expected public key');
    const k=new PublicKey(v);
    if(typeof v==='string')require(k.toBase58()===v,name+': noncanonical address');
    return k;
  }catch{throw new Error(name+': invalid public key');}
}
function idBytes(v){
  const b=Buffer.alloc(8);b.writeBigUInt64LE(amount(v,'farm ID'));return b;
}
export function fixtureAddresses(farmId, depositor){
  const program=address(FIXTURE_PROGRAM,'fixture program'),mint=address(FIXTURE_MINT,'fixture mint');
  const user=address(depositor,'depositor');
  require(PublicKey.isOnCurve(user.toBytes()),'fixture requires a single on-curve depositor');
  const derive=(...seeds)=>PublicKey.findProgramAddressSync(seeds,program)[0];
  const farm=derive(Buffer.from('farm-v1'),mint.toBuffer(),idBytes(farmId));
  const authority=derive(Buffer.from('authority-v1'),farm.toBuffer());
  const principal=derive(Buffer.from('principal-v1'),farm.toBuffer());
  const rewards=derive(Buffer.from('reward-v1'),farm.toBuffer());
  const userToken=getAssociatedTokenAddressSync(mint,user,false,TOKEN_PROGRAM_ID);
  const keys={program,mint,farm,authority,principal,rewards,depositor:user,userToken};
  const out=Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,v.toBase58()]));
  require(new Set(Object.values(out)).size===Object.keys(out).length,'aliased fixture addresses');
  return out;
}
function rawAccount(record,expected,size,label){
  require(record&&typeof record==='object',label+': missing account');
  require(address(record.address,label+' address').toBase58()===expected,label+': address mismatch');
  require(address(record.owner,label+' program owner').equals(TOKEN_PROGRAM_ID),label+': only legacy SPL Token is accepted');
  require(record.executable===false,label+': executable account rejected');
  require(Number.isSafeInteger(record.lamports)&&record.lamports>0,label+': invalid fixture lamports');
  require(Buffer.isBuffer(record.data)&&record.data.length===size,label+': invalid legacy layout length');
  return record.data;
}
function noOption(b,offset,label){
  const tag=b.readUInt32LE(offset);
  require(tag===0||tag===1,label+': invalid COption tag');
  require(tag===0,label+': authority/native option must be absent');
  // A None option's unused payload may retain old bytes in legacy SPL.
}
function readMint(record,keys){
  const b=rawAccount(record,keys.mint,82,'mint');
  require(b[45]===1,'mint: not initialized');
  require(b[44]===0,'mint: expected zero decimals for this fixture');
  noOption(b,0,'mint authority');
  noOption(b,46,'freeze authority');
  return b.readBigUInt64LE(36);
}
function readToken(record,expected,owner,keys,label){
  const b=rawAccount(record,expected,165,label);
  require(new PublicKey(b.subarray(0,32)).toBase58()===keys.mint,label+': wrong mint');
  require(new PublicKey(b.subarray(32,64)).toBase58()===owner,label+': wrong token authority');
  require(b[108]===1,label+': frozen or uninitialized token account');
  noOption(b,72,label+' delegate');
  noOption(b,109,label+' native account');
  require(b.readBigUInt64LE(121)===0n,label+': delegated amount must be zero');
  noOption(b,129,label+' close authority');
  return b.readBigUInt64LE(64);
}
const ledgerNames=['principalClaims','principalBalance','rewardBalance','freeRewards','reservedRewards'];
function inspectLedger(ledger){
  require(ledger&&typeof ledger==='object','missing modeled ledger snapshot');
  const v=Object.fromEntries(ledgerNames.map(k=>[k,amount(ledger[k],k)]));
  require(v.principalClaims===v.principalBalance,'principal ledger insolvent');
  require(v.freeRewards+v.reservedRewards===v.rewardBalance,'reward ledger insolvent');
  return v;
}
function details(snapshot){
  require(snapshot&&Number.isSafeInteger(snapshot.contextSlot)&&snapshot.contextSlot>=0,'invalid fixture slot');
  const keys=fixtureAddresses(snapshot.farmId,snapshot.depositor);
  const a=snapshot.accounts;
  require(a&&typeof a==='object','missing fixture accounts');
  const ledger=inspectLedger(snapshot.ledger);
  const supply=readMint(a.mint,keys);
  const principal=readToken(a.principal,keys.principal,keys.authority,keys,'principal vault');
  const rewards=readToken(a.rewards,keys.rewards,keys.authority,keys,'reward vault');
  const user=readToken(a.userToken,keys.userToken,keys.depositor,keys,'depositor token account');
  require(principal+rewards+user<=supply,'observed balances exceed fixed mint supply');
  require(principal>=ledger.principalBalance,'principal vault deficit');
  require(rewards>=ledger.rewardBalance,'reward vault deficit');
  return {keys,ledger,supply,principal,rewards,user,
    principalSurplus:principal-ledger.principalBalance,rewardSurplus:rewards-ledger.rewardBalance};
}
const strings=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,String(v)]));
export function inspectFarmSnapshot(snapshot){
  const d=details(snapshot);
  return {scope:SCOPE,addresses:d.keys,contextSlot:snapshot.contextSlot,
    modeled:strings(d.ledger),observed:strings({supply:d.supply,principal:d.principal,rewards:d.rewards,user:d.user}),
    uncreditedSurplus:strings({principal:d.principalSurplus,rewards:d.rewardSurplus}),
    authenticatedLedger:false,verifiedOnChainProgram:false};
}
function sameOtherBytes(before,after,token){
  require(before.lamports===after.lamports,'account lamports changed during token transfer');
  if(token){
    require(before.data.subarray(0,64).equals(after.data.subarray(0,64))&&
      before.data.subarray(72).equals(after.data.subarray(72)),'non-amount token bytes changed');
  }else require(before.data.equals(after.data),'mint bytes changed');
}
/** Compare an expected, independently obtained model transition with explicit
 * local account observations. Neither signer authenticity nor the proof of
 * the supplied transition is established by this check. */
export function verifyFarmDelta(before,after,transition){
  const a=details(before),b=details(after);
  require(Object.keys(a.keys).every(k=>a.keys[k]===b.keys[k]),'fixture identity changed');
  require(before.contextSlot<=after.contextSlot,'observation slots moved backwards');
  require(a.supply===b.supply,'mint supply changed');
  for(const key of ['mint','principal','rewards','userToken'])
    sameOtherBytes(before.accounts[key],after.accounts[key],key!=='mint');
  const d={principal:0n,rewards:0n,user:0n,free:0n,reserved:0n};
  require(transition&&typeof transition==='object','missing expected model transition');
  const n=amount(transition.amount,'principal or funding amount');
  require(n>0n,'transition amount must be positive');
  if(transition.kind==='fund'){
    d.rewards=n;d.user=-n;d.free=n;
  }else if(transition.kind==='deposit'){
    const cap=amount(transition.reserved,'new reservation');
    d.principal=n;d.user=-n;d.free=-cap;d.reserved=cap;
  }else if(transition.kind==='exit'){
    const cap=amount(transition.reserved,'closed reservation');
    const paid=amount(transition.rewardPaid,'reward paid');
    require(paid<=cap,'reward exceeds reservation');
    d.principal=-n;d.rewards=-paid;d.user=n+paid;d.free=cap-paid;d.reserved=-cap;
  }else throw new Error('unsupported model transition');
  require(b.principal-a.principal===d.principal&&b.rewards-a.rewards===d.rewards&&
    b.user-a.user===d.user,'observed token transfer delta differs');
  require(b.ledger.principalBalance-a.ledger.principalBalance===d.principal&&
    b.ledger.principalClaims-a.ledger.principalClaims===d.principal&&
    b.ledger.rewardBalance-a.ledger.rewardBalance===d.rewards&&
    b.ledger.freeRewards-a.ledger.freeRewards===d.free&&
    b.ledger.reservedRewards-a.ledger.reservedRewards===d.reserved,'modeled liability delta differs');
  require(a.principalSurplus===b.principalSurplus&&a.rewardSurplus===b.rewardSurplus,
    'transition spent or credited untracked surplus');
  require(d.principal+d.rewards+d.user===0n,'token conservation failure');
  return {scope:SCOPE,kind:transition.kind,observedDelta:strings({principal:d.principal,rewards:d.rewards,user:d.user}),
    checked:true,authenticatedLedger:false,transactionCommitVerified:false};
}
