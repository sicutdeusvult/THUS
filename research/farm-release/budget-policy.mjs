// Exact integer, offline budget design research. No network, signer,
// token transfer, production configuration or deployment.
const MAX=(1n<<64n)-1n;
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
function raw(s,label){
  need(typeof s==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(s)&&BigInt(s)<=MAX,
    label+': exact u64 decimal string required');
  return BigInt(s);
}
function gcd(a,b){while(b!==0n){[a,b]=[b,a%b];}return a;}
const min=(a,b)=>a<b?a:b;
export function budgetPolicy(input){
  const B=raw(input.budgetRaw,'budget'),D=raw(input.durationTicks,'duration');
  const N=raw(input.fullTermRateNum,'full-term numerator'),Q=raw(input.fullTermRateDen,'full-term denominator');
  const C=raw(input.principalCapRaw,'principal cap');
  need(B>0n&&D>0n&&N>0n&&Q>0n&&C>0n,'positive budget, duration, rate and capacity required');
  // Full-term fraction N/Q, not a percent and not compounded.
  const g=gcd(N,Q*D),n=N/g,d=Q*D/g;
  need(n<=MAX&&d<=MAX,'reduced tick rate exceeds u64');
  const maxCap=min(MAX,B*d/(D*n));
  need(C<=maxCap,'capacity exceeds whole-campaign reward envelope');
  const full=C*D*n/d;
  return {budget:B,duration:D,cap:C,num:n,den:d,maxCap,fullRewardUpper:full,margin:B-full};
}
export function rewardEnvelope(p,elapsed){
  const t=raw(elapsed,'elapsed');
  return p.cap*min(t,p.duration)*p.num/p.den;
}
export function quote(p,amount,opened,exited){
  const a=raw(amount,'amount'),o=raw(opened,'opened'),t=raw(exited,'exited');
  need(a>0n&&a<=p.cap&&o<p.duration&&t>=o,'invalid proposed position');
  return {principal:a,maximumReward:a*(p.duration-o)*p.num/p.den,
    earnedReward:a*(min(t,p.duration)-o)*p.num/p.den};
}
// Explicit fixed-budget model: budget available at start; open positions
// reserve their entire remaining-term reward. No further funding or
// administration. All amounts are raw token units. Time is abstract
// monotone integer ticks; wall-clock binding and actual ledger refinement
// are deliberately separate obligations.
export function simulateCampaign(input,events){
  const p=budgetPolicy(input);
  let clock=0n,principal=0n,free=p.budget,reserved=0n,paid=0n,exposure=0n,next=0n;
  const open=new Map(),trace=[];
  function check(){
    let principalSum=0n,reservedSum=0n,unpaidScaled=0n;
    for(const v of open.values()){
      principalSum+=v.amount;reservedSum+=v.reserve;
      unpaidScaled+=v.amount*(clock-v.opened)*p.num;
    }
    need(principal===principalSum&&reserved===reservedSum,'position sums differ');
    need(principal<=p.cap&&free+reserved+paid===p.budget,'capacity or reserve invariant');
    need(exposure<=p.cap*clock&&paid*p.den+unpaidScaled<=exposure*p.num,
      'time-integrated reward invariant');
    need(paid<=p.cap*clock*p.num/p.den,'payout exceeds elapsed envelope');
    need(clock===p.duration||paid<p.budget,'reserve exhausted before end');
  }
  check();
  for(const e of events){
    const t=raw(e.at,'event time');
    need(t>=clock,'regressed time');
    const now=min(t,p.duration);
    exposure+=principal*(now-clock);clock=now;
    let reward=0n;
    if(e.kind==='open'){
      const id=raw(e.id,'position id'),a=raw(e.amount,'deposit amount');
      need(id===next&&next<MAX&&!open.has(id),'invalid position nonce');
      need(a>0n&&clock<p.duration&&principal+a<=p.cap,'deposit capacity or term exceeded');
      const q=quote(p,e.amount,String(clock),String(p.duration));
      need(q.maximumReward<=free,'insufficient uncommitted reserve');
      free-=q.maximumReward;reserved+=q.maximumReward;principal+=a;
      open.set(id,{amount:a,opened:clock,reserve:q.maximumReward});next++;
    }else if(e.kind==='exit'){
      const id=raw(e.id,'position id'),v=open.get(id);
      need(v!==undefined,'unknown or closed position');
      reward=v.amount*(clock-v.opened)*p.num/p.den;
      need(reward<=v.reserve,'reward exceeds reservation');
      principal-=v.amount;reserved-=v.reserve;free+=v.reserve-reward;paid+=reward;
      open.delete(id);
    }else need(e.kind==='advance','unknown event');
    check();
    trace.push({elapsed:clock,principal,free,reserved,paid,reward,remainingRewardVault:free+reserved,
      exposure,upper:p.cap*clock*p.num/p.den});
  }
  return {policy:p,trace};
}
