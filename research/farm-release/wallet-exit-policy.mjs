// Versioned local reference for the confirmed wallet/claim/exit policy.
// All amounts are raw token units. Wallet strings are synthetic owner
// identities; signed=true is a model input, not a cryptographic signature.
// No transactions, production executable or runtime clock proof.
import {readFileSync} from 'node:fs';
import {budgetPolicy} from './budget-policy.mjs';
export const PROFILE=JSON.parse(readFileSync(new URL('./confirmed-campaign.json',import.meta.url)));
const P=budgetPolicy(PROFILE), MAX=(1n<<64n)-1n;
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const min=(a,b)=>a<b?a:b;
function raw(v,label){
  need(typeof v==='string'&&/^(0|[1-9]\d{0,19})$/.test(v)&&BigInt(v)<=MAX,
    label+': exact u64 decimal string required');
  return BigInt(v);
}
export const LIMITS=Object.freeze({...P,minimum:raw(PROFILE.minDepositRaw,'minimum'),
  walletCap:raw(PROFILE.walletCapRaw,'wallet cap'),delay:raw(PROFILE.exitDelaySeconds,'delay')});
need(LIMITS.minimum>0n&&LIMITS.minimum<=LIMITS.walletCap&&LIMITS.walletCap<=LIMITS.cap&&
  LIMITS.delay>0n&&LIMITS.delay<=LIMITS.duration,'invalid confirmed policy');
const earned=(v,t)=>v.amount*(min(t,LIMITS.duration)-v.opened)*LIMITS.num/LIMITS.den;
export function initialWalletCampaign(){
  // Model starts with the entire fixed reserve funded. Actual one-time
  // funding/activation policy and SPL vault correspondence are later gates.
  return {now:0n,elapsed:0n,principal:0n,free:LIMITS.budget,reserved:0n,paid:0n,
    exposure:0n,next:0n,positions:new Map(),wallets:new Map()};
}
export function check(s){
  const p=LIMITS;let principal=0n,reserved=0n,pendingScaled=0n;
  need(s.now>=0n&&s.elapsed===min(s.now,p.duration)&&s.elapsed>=0n&&s.next>=0n&&s.next<=MAX,'clock or nonce invariant');
  need(s.principal>=0n&&s.free>=0n&&s.reserved>=0n&&s.paid>=0n&&s.exposure>=0n,'negative ledger');
  need(s.positions.size===s.wallets.size,'wallet index cardinality');
  for(const [id,v] of s.positions){
    need(id===v.id&&id>=0n&&id<s.next&&s.wallets.get(v.wallet)===id,'wallet or position index invariant');
    need(v.amount>=p.minimum&&v.amount<=p.walletCap&&v.opened>=0n&&v.opened<p.duration&&v.opened<=s.elapsed,'position admission invariant');
    const cap=earned(v,p.duration),accrued=earned(v,s.now);
    need(v.maximum===cap&&v.claimed>=0n&&v.claimed<=accrued&&accrued<=cap,'position reward invariant');
    if(v.requested!==null){
      need(v.requested>=v.opened&&v.requested<=s.now&&v.ready===v.requested+p.delay&&v.ready<=MAX,'exit delay invariant');
    }else need(v.ready===null,'unrequested exit invariant');
    principal+=v.amount;reserved+=cap-v.claimed;
    pendingScaled+=v.amount*(s.elapsed-v.opened)*p.num-v.claimed*p.den;
  }
  need(principal===s.principal&&reserved===s.reserved&&principal<=p.cap,'aggregate liability/cap invariant');
  need(s.free+s.reserved+s.paid===p.budget,'fixed reward reserve conservation');
  need(s.exposure<=p.cap*s.elapsed&&s.paid*p.den+pendingScaled<=s.exposure*p.num,'integrated accrual invariant');
  need(s.paid<=p.cap*s.elapsed*p.num/p.den&&s.paid<=p.fullRewardUpper,'cumulative payout envelope');
  need(s.free+s.reserved>=p.margin,'minimum unspent reward margin');
  return true;
}
export function transition(prior,e){
  check(prior);
  // A failure returns no candidate state and cannot mutate prior maps or
  // position values. The test corpus checks this for every rejected action.
  const s={...prior,positions:new Map(prior.positions),wallets:new Map(prior.wallets)};
  const now=raw(e.at,'time');
  need(now>=prior.now,'regressed time');
  s.now=now;s.elapsed=min(now,LIMITS.duration);
  s.exposure+=s.principal*(s.elapsed-prior.elapsed);
  const receipt={kind:e.kind,at:now,principalIn:0n,principalOut:0n,rewardOut:0n,readyAt:null};
  if(e.kind==='advance'){check(s);return {state:s,receipt};}
  need(['deposit','claim','requestExit','exit'].includes(e.kind),'unknown action');
  need(typeof e.wallet==='string'&&e.wallet.length>0&&e.wallet.length<=128&&e.signed===true,'owner signature required');
  const id=raw(e.id,'position ID');
  if(e.kind==='deposit'){
    const a=raw(e.amount,'amount');
    need(now<LIMITS.duration,'campaign closed to deposits');
    need(a>=LIMITS.minimum&&a<=LIMITS.walletCap,'wallet deposit bounds');
    need(!s.wallets.has(e.wallet),'wallet already has an active position');
    need(id===s.next&&s.next<MAX,'invalid position nonce');
    need(s.principal+a<=LIMITS.cap,'global deposit capacity');
    const v={id,wallet:e.wallet,amount:a,opened:now,claimed:0n,requested:null,ready:null,maximum:0n};
    v.maximum=earned(v,LIMITS.duration);
    need(v.maximum<=s.free,'insufficient uncommitted reserve');
    s.free-=v.maximum;s.reserved+=v.maximum;s.principal+=a;s.next++;
    s.positions.set(id,v);s.wallets.set(e.wallet,id);receipt.principalIn=a;
  }else{
    const before=s.positions.get(id);
    need(before&&before.wallet===e.wallet&&s.wallets.get(e.wallet)===id,'position owner or nonce differs');
    const v={...before};
    if(e.kind==='requestExit'){
      need(v.requested===null,'withdrawal already requested');
      need(now+LIMITS.delay<=MAX,'withdrawal deadline overflow');
      v.requested=now;v.ready=now+LIMITS.delay;s.positions.set(id,v);
      receipt.readyAt=v.ready;
    }else{
      if(e.kind==='exit')need(v.ready!==null&&now>=v.ready,'withdrawal waiting period');
      const total=earned(v,now),due=total-v.claimed;
      need(due>=0n&&total<=v.maximum,'invalid cumulative reward');
      if(e.kind==='claim')need(due>0n,'no additional accrued reward');
      s.reserved-=due;s.paid+=due;receipt.rewardOut=due;v.claimed=total;
      if(e.kind==='claim')s.positions.set(id,v);
      else{
        const unused=v.maximum-v.claimed;
        s.reserved-=unused;s.free+=unused;s.principal-=v.amount;
        s.positions.delete(id);s.wallets.delete(e.wallet);receipt.principalOut=v.amount;
      }
    }
  }
  check(s);
  return {state:s,receipt};
}
