//! V2 fixed-campaign native transition candidate. NOT an SBF entrypoint.
//! An adapter must authenticate canonical per-wallet accounts, signers,
//! monotone time, exact funding and atomic CPI. No live operations.
#[cfg(not(target_os = "solana"))]
use std::io::{self,BufRead,Write};
#[cfg(any(test,target_os = "solana"))]
#[path = "native-invocation.rs"]
mod native_invocation;
type R<T>=Result<T,()>;
type Key=[u8;32];
const BUDGET:u64=60_000_000_000_000;
const CAP:u64=164_000_000_000_000;
const MIN:u64=300_000_000_000;
const WALLET_MAX:u64=500_000_000_000;
const DURATION:u64=31_536_000;
const DELAY:u64=604_800;
const DEN:u64=86_400_000;
// Version 3 appends immutable activation Unix time to the existing accounting bytes.
const FARM_LEN:usize=80;
#[cfg(test)]
const START:i64=1_800_000_000; // fixture only, never compiled into production
const WALLET_LEN:usize=90;
fn need(b:bool)->R<()>{if b{Ok(())}else{Err(())}}
fn add(a:u64,b:u64)->R<u64>{a.checked_add(b).ok_or(())}
fn sub(a:u64,b:u64)->R<u64>{a.checked_sub(b).ok_or(())}
fn valid_start(start:u64)->bool{start>0&&start<=(i64::MAX as u64)-DURATION-DELAY}
fn read(b:&[u8],i:usize)->u64{u64::from_le_bytes(b[i..i+8].try_into().expect("checked layout"))}
fn put(b:&mut[u8],i:usize,v:u64){b[i..i+8].copy_from_slice(&v.to_le_bytes());}
fn reward(amount:u64,opened:u64,now:u64)->R<u64>{
    let dt=sub(now.min(DURATION),opened)?;
    u64::try_from(u128::from(amount)*u128::from(dt)/u128::from(DEN)).map_err(|_|())
}
#[derive(Clone,Debug,PartialEq,Eq)]
struct Farm{now:u64,next:u64,principal:u64,free:u64,reserved:u64,paid:u64,exposure:u128,start:u64}
impl Farm{
    // Test-only funded genesis; never treats an unfunded live vault as funded.
    #[cfg(test)]
    fn funded()->Self{Self{now:0,next:0,principal:0,free:BUDGET,reserved:0,paid:0,exposure:0,start:START as u64}}
    fn check(&self)->R<()>{
        need(valid_start(self.start))?;
        need(self.principal<=CAP && add(add(self.free,self.reserved)?,self.paid)?==BUDGET)?;
        need(self.exposure<=u128::from(CAP)*u128::from(self.now.min(DURATION)))?;
        need(u128::from(self.paid)*u128::from(DEN)<=self.exposure)?;
        need(self.paid<=reward(CAP,0,DURATION)?)
    }
    fn decode(b:&[u8])->R<Self>{
        need(b.len()==FARM_LEN && &b[..8]==b"THUSFRM3")?;
        let f=Self{now:read(b,8),next:read(b,16),principal:read(b,24),free:read(b,32),
            reserved:read(b,40),paid:read(b,48),exposure:u128::from_le_bytes(b[56..72].try_into().map_err(|_|())?),start:read(b,72)};
        f.check()?;Ok(f)
    }
    fn encode(&self)->[u8;FARM_LEN]{
        let mut b=[0;FARM_LEN];b[..8].copy_from_slice(b"THUSFRM3");
        for (i,v) in [self.now,self.next,self.principal,self.free,self.reserved,self.paid].into_iter().enumerate(){put(&mut b,8+8*i,v);}
        b[56..72].copy_from_slice(&self.exposure.to_le_bytes());put(&mut b,72,self.start);b
    }
    fn advance(&mut self,now:u64)->R<()>{
        need(now>=self.now)?;
        let dt=sub(now.min(DURATION),self.now.min(DURATION))?;
        self.exposure=self.exposure.checked_add(u128::from(self.principal)*u128::from(dt)).ok_or(())?;
        self.now=now;Ok(())
    }
}
#[derive(Clone,Debug,PartialEq,Eq)]
struct Wallet{owner:Key,active:bool,id:u64,amount:u64,opened:u64,maximum:u64,claimed:u64,requested:Option<u64>}
impl Wallet{
    fn tombstone(owner:Key,id:u64)->Self{
        Self{owner,active:false,id,amount:0,opened:0,maximum:0,claimed:0,requested:None}
    }
    fn check(&self,f:&Farm)->R<()>{
        need(self.id<f.next)?;
        if !self.active{return need(*self==Self::tombstone(self.owner,self.id));}
        need((MIN..=WALLET_MAX).contains(&self.amount)&&self.amount<=f.principal)?;
        need(self.opened<DURATION&&self.opened<=f.now)?;
        need(self.maximum==reward(self.amount,self.opened,DURATION)?)?;
        need(self.claimed<=reward(self.amount,self.opened,f.now)?&&self.claimed<=f.paid)?;
        need(sub(self.maximum,self.claimed)?<=f.reserved)?;
        if let Some(t)=self.requested{need(t>=self.opened&&t<=f.now&&t.checked_add(DELAY).is_some())?;}
        Ok(())
    }
    fn decode(b:&[u8])->R<Self>{
        need(b.len()==WALLET_LEN&&&b[..8]==b"THUSWLT2"&&b[40]<=1&&b[81]<=1)?;
        let t=read(b,82);need(b[81]==1||t==0)?;
        Ok(Self{owner:b[8..40].try_into().map_err(|_|())?,active:b[40]==1,id:read(b,41),
            amount:read(b,49),opened:read(b,57),maximum:read(b,65),claimed:read(b,73),
            requested:if b[81]==1{Some(t)}else{None}})
    }
    fn encode(&self)->[u8;WALLET_LEN]{
        let mut b=[0;WALLET_LEN];b[..8].copy_from_slice(b"THUSWLT2");
        b[8..40].copy_from_slice(&self.owner);b[40]=u8::from(self.active);
        for (i,v) in [self.id,self.amount,self.opened,self.maximum,self.claimed].into_iter().enumerate(){put(&mut b,41+8*i,v);}
        if let Some(t)=self.requested{b[81]=1;put(&mut b,82,t);}
        b
    }
}
#[derive(Clone,Copy)]
enum Action{Deposit(u64,u64),Claim(u64),Request(u64),Exit(u64)}
#[derive(Debug,PartialEq,Eq)]
struct Plan{farm:Farm,wallet:Wallet,principal_in:u64,principal_out:u64,reward_out:u64,ready:Option<u64>}
fn plan(mut f:Farm,w:Option<Wallet>,owner:Key,signed:bool,now:u64,action:Action)->R<Plan>{
    f.check()?;need(signed)?;
    if let Some(v)=&w{need(v.owner==owner)?;v.check(&f)?;}
    f.advance(now)?;
    let mut principal_in=0;let mut principal_out=0;let mut reward_out=0;let mut ready=None;
    let wallet=match action{
        Action::Deposit(id,n)=>{
            need(now<DURATION&&(MIN..=WALLET_MAX).contains(&n)&&id==f.next)?;
            need(w.as_ref().map_or(true,|v|!v.active))?;
            f.principal=add(f.principal,n)?;need(f.principal<=CAP)?;
            let maximum=reward(n,now,DURATION)?;
            f.free=sub(f.free,maximum)?;f.reserved=add(f.reserved,maximum)?;
            f.next=add(f.next,1)?;principal_in=n;
            Wallet{owner,active:true,id,amount:n,opened:now,maximum,claimed:0,requested:None}
        }
        Action::Claim(id)|Action::Request(id)|Action::Exit(id)=>{
            let mut v=w.ok_or(())?;
            need(v.active&&v.id==id)?;
            if matches!(action,Action::Request(_)){
                need(v.requested.is_none())?;
                ready=Some(add(now,DELAY)?);v.requested=Some(now);v
            }else{
                let exiting=matches!(action,Action::Exit(_));
                if exiting{need(now>=add(v.requested.ok_or(())?,DELAY)?)?;}
                let total=reward(v.amount,v.opened,now)?;
                reward_out=sub(total,v.claimed)?;
                need(total<=v.maximum&&(exiting||reward_out>0))?;
                f.reserved=sub(f.reserved,reward_out)?;f.paid=add(f.paid,reward_out)?;
                v.claimed=total;
                if exiting{
                    let unused=sub(v.maximum,v.claimed)?;
                    f.reserved=sub(f.reserved,unused)?;f.free=add(f.free,unused)?;
                    f.principal=sub(f.principal,v.amount)?;principal_out=v.amount;
                    Wallet::tombstone(owner,id)
                }else{v}
            }
        }
    };
    f.check()?;wallet.check(&f)?;
    Ok(Plan{farm:f,wallet,principal_in,principal_out,reward_out,ready})
}
#[cfg(not(target_os = "solana"))]
fn hex(b:&[u8])->String{b.iter().map(|x|format!("{x:02x}")).collect()}
#[cfg(not(target_os = "solana"))]
fn unhex(s:&str,len:usize)->R<Vec<u8>>{
    need(s.len()==2*len&&s.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c)))?;
    (0..s.len()).step_by(2).map(|i|u8::from_str_radix(&s[i..i+2],16).map_err(|_|())).collect()
}
#[cfg(not(target_os = "solana"))]
fn num(s:&str)->R<u64>{let n:u64=s.parse().map_err(|_|())?;need(n.to_string()==s)?;Ok(n)}
#[cfg(not(target_os = "solana"))]
fn run(line:&str)->R<Plan>{
    let a:Vec<_>=line.split_ascii_whitespace().collect();need(a.len()==8)?;
    let f=Farm::decode(&unhex(a[0],FARM_LEN)?)?;
    let w=if a[1]=="-"{None}else{Some(Wallet::decode(&unhex(a[1],WALLET_LEN)?)?)};
    let owner=unhex(a[2],32)?.try_into().map_err(|_|())?;
    let signed=match a[3]{"1"=>true,"0"=>false,_=>return Err(())};
    let now=num(a[4])?;let id=num(a[6])?;let amount=num(a[7])?;
    let action=match(a[5],amount){
        ("deposit",n)=>Action::Deposit(id,n),("claim",0)=>Action::Claim(id),
        ("requestExit",0)=>Action::Request(id),("exit",0)=>Action::Exit(id),_=>return Err(())};
    plan(f,w,owner,signed,now,action)
}
#[cfg(not(target_os = "solana"))]
fn main()->io::Result<()>{
    let mut out=io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines(){
        match run(&line?){
            Err(())=>writeln!(out,"reject")?,
            Ok(p)=>writeln!(out,"ok {} {} {} {} {} {}",hex(&p.farm.encode()),hex(&p.wallet.encode()),
                p.principal_in,p.principal_out,p.reward_out,p.ready.map_or("-".to_owned(),|t|t.to_string()))?,
        }
    }
    out.flush()
}
#[cfg(test)]
mod tests{
    use super::*;
    const OWNER:Key=[7;32];
    #[test]fn exact_account_versions_and_noncanonical_tags(){
        let f=Farm::funded();assert_eq!(Farm::decode(&f.encode()),Ok(f.clone()));
        let mut b=f.encode();b[7]=b'1';assert!(Farm::decode(&b).is_err());
        assert!(Farm::decode(&b[..71]).is_err());
        let mut b=f.encode();b[7]=b'2';assert!(Farm::decode(&b).is_err());assert!(Farm::decode(&b[..72]).is_err());
        for start in [0,u64::MAX,(i64::MAX as u64)-DURATION-DELAY+1]{let mut b=f.encode();put(&mut b,72,start);assert!(Farm::decode(&b).is_err());}
        let p=plan(f,None,OWNER,true,0,Action::Deposit(0,MIN)).unwrap();
        let mut b=p.wallet.encode();assert_eq!(Wallet::decode(&b),Ok(p.wallet));
        b[81]=2;assert!(Wallet::decode(&b).is_err());b[81]=0;b[82]=1;
        assert!(Wallet::decode(&b).is_err());
    }
    #[test]fn limits_and_claim_delay_replay(){
        let f=Farm::funded();
        for n in [MIN-1,WALLET_MAX+1]{assert!(plan(f.clone(),None,OWNER,true,0,Action::Deposit(0,n)).is_err());}
        let p=plan(f,None,OWNER,true,0,Action::Deposit(0,MIN)).unwrap();
        assert!(plan(p.farm.clone(),Some(p.wallet.clone()),OWNER,true,0,Action::Deposit(1,MIN)).is_err());
        let p=plan(p.farm,Some(p.wallet),OWNER,true,0,Action::Request(0)).unwrap();
        assert_eq!(p.ready,Some(DELAY));
        assert!(plan(p.farm.clone(),Some(p.wallet.clone()),OWNER,true,1,Action::Request(0)).is_err());
        assert!(plan(p.farm.clone(),Some(p.wallet.clone()),OWNER,true,DELAY-1,Action::Exit(0)).is_err());
        let p=plan(p.farm,Some(p.wallet),OWNER,true,86400,Action::Claim(0)).unwrap();
        assert_eq!(p.reward_out,300_000_000);
        let p=plan(p.farm,Some(p.wallet),OWNER,true,DELAY,Action::Exit(0)).unwrap();
        assert_eq!(p.principal_out,MIN);assert_eq!(p.reward_out,1_800_000_000);
        assert_eq!(p.farm.principal,0);assert_eq!(p.farm.paid,2_100_000_000);
        assert_eq!(p.wallet,Wallet::tombstone(OWNER,0));
        assert!(plan(p.farm.clone(),Some(p.wallet.clone()),OWNER,true,DELAY,Action::Exit(0)).is_err());
        let q=plan(p.farm,Some(p.wallet),OWNER,true,DELAY,Action::Deposit(1,WALLET_MAX)).unwrap();
        assert_eq!(q.wallet.id,1);
    }
    #[test]fn invalid_state_and_deadline_overflow(){
        let mut f=Farm::funded();f.free-=1;assert!(Farm::decode(&f.encode()).is_err());
        let mut f=Farm::funded();f.exposure=1;assert!(Farm::decode(&f.encode()).is_err());
        let p=plan(Farm::funded(),None,OWNER,true,0,Action::Deposit(0,MIN)).unwrap();
        assert!(plan(p.farm.clone(),Some(p.wallet.clone()),OWNER,true,u64::MAX,Action::Request(0)).is_err());
        assert!(plan(p.farm,Some(p.wallet),[8;32],true,0,Action::Claim(0)).is_err());
    }
}
