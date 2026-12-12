// Terminal recovery for the local V2 executable candidate.
// The treasury owner is fixed by the user's development approval. The
// runtime derives its ATA from the configured mint and legacy Token ID.
// This does not authorize a mainnet build or transfer.
const TREASURY:Key=[6,121,135,48,82,41,4,4,213,189,4,7,133,105,246,68,
    200,23,4,73,124,77,243,133,189,255,59,31,235,21,116,122];
const CLOSED_MAGIC:&[u8;8]=b"THUSCLS3";
const TERMINAL_LEN:usize=8;
#[derive(Clone,Copy)]
struct TerminalExpected{actor:Key,farm:Key,authority:Key,principal:Key,rewards:Key,recipient:Key}
impl TerminalExpected{
    fn keys(&self)->[Key;TERMINAL_LEN]{[self.actor,self.farm,self.authority,MINT,self.principal,self.rewards,self.recipient,TOKEN]}
}
#[derive(Debug,PartialEq,Eq)]
struct ClosedFarm{now:u64,next:u64,recovered:u64,paid:u64,exposure:u128,start:u64}
impl ClosedFarm{
    fn from_active(mut f:Farm,now:u64)->R<Self>{
        f.check()?;
        // Positive active principal and exact sum are reachable-state
        // invariants. No sweep while any principal or commitment remains.
        need(now>=DURATION&&f.principal==0&&f.reserved==0&&f.free>0)?;
        f.advance(now)?;f.check()?;
        need(add(f.free,f.paid)?==BUDGET)?;
        Ok(Self{now:f.now,next:f.next,recovered:f.free,paid:f.paid,exposure:f.exposure,start:f.start})
    }
    fn encode(&self)->[u8;FARM_LEN]{
        let mut b=[0;FARM_LEN];b[..8].copy_from_slice(CLOSED_MAGIC);
        // Same length, deliberately disjoint magic. Offsets 24 and 40
        // remain zero liabilities; offset 32 is recovered, not free.
        for(i,v)in [self.now,self.next,0,self.recovered,0,self.paid].into_iter().enumerate(){put(&mut b,8+8*i,v);}
        b[56..72].copy_from_slice(&self.exposure.to_le_bytes());put(&mut b,72,self.start);b
    }
}
#[derive(Debug,PartialEq,Eq)]
struct TerminalPlan{closed:ClosedFarm,leg:Leg,reward_after:u64,recipient_after:u64}
fn terminal_plan(e:&TerminalExpected,a:&[Account],unix:i64,rent:&MinRent)->R<TerminalPlan>{
    need(a.len()==TERMINAL_LEN)?;
    let keys=e.keys();let lengths=[0,FARM_LEN,0,82,165,165,165,0];
    for(i,x)in a.iter().enumerate(){
        need(x.key==keys[i]&&x.key!=PROGRAM&&x.key!=SYSTEM&&!keys[..i].contains(&x.key))?;
        need(x.signer==(i==ACTOR)&&x.executable==(i==TOKEN_I))?;
        // Actor may be the fee payer; principal is explicitly read-only.
        if i!=ACTOR{need(x.writable==matches!(i,FARM|REWARDS|USER))?;}
        if i==TOKEN_I{need(x.data.len()<=MAX_EXECUTABLE)?;}
        else{need(x.data.len()==lengths[i])?;}
        if matches!(i,FARM|MINT_I|PRINCIPAL|REWARDS|USER){need(rent[i]>0&&x.lamports>=rent[i])?;}
    }
    need(a[ACTOR].owner==SYSTEM&&a[ACTOR].lamports>0&&a[AUTH].owner==SYSTEM&&a[FARM].owner==PROGRAM)?;
    let f=Farm::decode(a[FARM].data)?; // rejects the terminal magic
    let supply=mint(&a[MINT_I])?;
    let pb=token(&a[PRINCIPAL],e.authority)?;
    let rb=token(&a[REWARDS],e.authority)?;
    let tb=token(&a[USER],TREASURY)?;
    need(u128::from(pb)+u128::from(rb)+u128::from(tb)<=u128::from(supply))?;
    let elapsed=relative_time(unix,f.start)?;
    let closed=ClosedFarm::from_active(f,elapsed)?;
    let amount=closed.recovered;
    // Recover only credited rewards; any physical surplus remains.
    let reward_after=sub(rb,amount)?;
    let recipient_after=add(tb,amount)?;
    Ok(TerminalPlan{closed,leg:Leg{from:REWARDS,to:USER,signer:AUTH,amount},reward_after,recipient_after})
}
#[cfg(test)]
mod terminal_tests{
    use super::*;
    const RENTS:MinRent=[0,100,0,100,100,100,100,0,0];
    fn expected()->TerminalExpected{TerminalExpected{actor:[21;32],farm:[22;32],authority:[23;32],
        principal:[24;32],rewards:[25;32],recipient:[26;32]}}
    struct Fixture{e:TerminalExpected,data:[Vec<u8>;TERMINAL_LEN]}
    impl Fixture{
        fn new()->Self{
            let e=expected();let mut m=vec![0;82];put(&mut m,36,BUDGET+100);m[44]=6;m[45]=1;
            let data=[vec![],Farm::funded().encode().to_vec(),vec![],m,vault_bytes(e.authority,7).to_vec(),
                vault_bytes(e.authority,BUDGET+11).to_vec(),vault_bytes(TREASURY,13).to_vec(),vec![1,2,3]];
            Self{e,data}
        }
        fn views(&self)->[Account<'_>;TERMINAL_LEN]{
            let keys=self.e.keys();let owners=[SYSTEM,PROGRAM,SYSTEM,TOKEN,TOKEN,TOKEN,TOKEN,[29;32]];
            std::array::from_fn(|i|Account{key:keys[i],owner:owners[i],lamports:1000,signer:i==ACTOR,
                writable:matches!(i,FARM|REWARDS|USER),executable:i==TOKEN_I,data:&self.data[i]})
        }
        fn plan(&self,now:u64)->R<TerminalPlan>{terminal_plan(&self.e,&self.views(),START+now as i64,&RENTS)}
    }
    #[test]fn terminal_exact_amount_and_disjoint_state(){
        let mut f=Fixture::new();
        let p=f.plan(DURATION).unwrap();
        assert_eq!(p.leg,Leg{from:REWARDS,to:USER,signer:AUTH,amount:BUDGET});
        assert_eq!(p.reward_after,11);assert_eq!(p.recipient_after,BUDGET+13);
        assert_eq!(p.closed.recovered,BUDGET);assert_eq!(p.closed.paid,0);
        let b=p.closed.encode();assert_eq!(&b[..8],CLOSED_MAGIC);
        assert_eq!(read(&b,8),DURATION);assert_eq!(read(&b,24),0);assert_eq!(read(&b,40),0);
        assert_eq!(read(&b,32),BUDGET);assert_eq!(read(&b,72),START as u64);assert!(Farm::decode(&b).is_err());
        f.data[FARM]=b.to_vec();
        assert!(f.plan(DURATION).is_err());assert!(f.plan(DURATION+1).is_err());
    }
    #[test]fn terminal_time_and_liabilities(){
        let mut f=Fixture::new();
        assert!(f.plan(DURATION-1).is_err());
        let mut ledger=Farm::funded();ledger.now=DURATION+1;
        f.data[FARM]=ledger.encode().to_vec();assert!(f.plan(DURATION).is_err());
        ledger.now=DURATION;ledger.principal=MIN;f.data[FARM]=ledger.encode().to_vec();
        assert!(f.plan(DURATION).is_err());
        ledger.principal=0;ledger.free-=1;ledger.reserved=1;
        f.data[FARM]=ledger.encode().to_vec();assert!(f.plan(DURATION).is_err());
        // Fully paid full-capacity witness: preserve paid and exposure,
        // never interpret recovered amount as a depositor reward.
        ledger.reserved=0;ledger.paid=reward(CAP,0,DURATION).unwrap();
        ledger.free=BUDGET-ledger.paid;ledger.exposure=u128::from(CAP)*u128::from(DURATION);
        f.data[FARM]=ledger.encode().to_vec();put(&mut f.data[REWARDS],64,ledger.free+11);
        let p=f.plan(DURATION).unwrap();assert_eq!(p.closed.paid,59_860_000_000_000);
        assert_eq!(p.leg.amount,140_000_000_000);assert_eq!(p.reward_after,11);
    }
    #[test]fn terminal_rejects_bad_roles_and_balances(){
        let mut f=Fixture::new();let a=f.views();
        let reject=|a:&[Account]|assert!(terminal_plan(&f.e,a,START+DURATION as i64,&RENTS).is_err());
        for i in 0..TERMINAL_LEN{
            let mut b=a;b[i].key=[31;32];reject(&b);
            let mut b=a;b[i].signer=!b[i].signer;reject(&b);
            let mut b=a;b[i].executable=!b[i].executable;reject(&b);
            if i!=ACTOR{let mut b=a;b[i].writable=!b[i].writable;reject(&b);}
        }
        let mut b=a;b[USER].key=b[REWARDS].key;reject(&b);
        let wrong=vault_bytes(f.e.actor,13);let mut b=a;b[USER].data=&wrong;reject(&b);
        let mut delegated=vault_bytes(TREASURY,13);delegated[72]=1;
        let mut b=a;b[USER].data=&delegated;reject(&b);
        let mut closed=vault_bytes(TREASURY,13);closed[129]=1;
        let mut b=a;b[USER].data=&closed;reject(&b);
        put(&mut f.data[REWARDS],64,BUDGET-1);assert!(f.plan(DURATION).is_err());
        put(&mut f.data[REWARDS],64,BUDGET+11);put(&mut f.data[USER],64,u64::MAX);
        assert!(f.plan(DURATION).is_err());
    }
}
