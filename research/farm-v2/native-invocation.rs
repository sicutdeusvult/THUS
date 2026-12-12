//! V2 account admission and transfer boundary, host model only.
//! Expected keys, signer bits, clock and rent MUST be derived from the actual
//! runtime, never from instruction data. This module does not derive PDAs,
//! authenticate signatures, read a sysvar, execute a CPI or initialize accounts.
use super::*;
#[cfg(target_os = "solana")]
#[path = "runtime-entry.rs"]
mod runtime_entry;
const SYSTEM:Key=[0;32];
const PROGRAM:Key=[10;32]; // local synthetic identity, not proposed production key
const MINT:Key={let mut k=[0;32];k[31]=1;k};
const TOKEN:Key=[6,221,246,225,215,101,161,147,217,203,225,70,206,235,121,172,
    28,180,133,237,95,91,55,145,58,140,245,133,126,255,0,169];
const DECIMALS:u8=6;
const ACTOR:usize=0; const FARM:usize=1; const AUTH:usize=2;
const MINT_I:usize=3; const PRINCIPAL:usize=4; const REWARDS:usize=5;
const USER:usize=6; const TOKEN_I:usize=7; const WALLET:usize=8;
const MAX_EXECUTABLE:usize=10*1024*1024;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Account<'a>{key:Key,owner:Key,lamports:u64,signer:bool,writable:bool,executable:bool,data:&'a[u8]}
#[derive(Clone,Copy)]
struct Expected{actor:Key,farm:Key,authority:Key,principal:Key,rewards:Key,user:Key,wallet:Key}
impl Expected{
    fn keys(&self)->[Key;9]{[self.actor,self.farm,self.authority,MINT,self.principal,self.rewards,self.user,TOKEN,self.wallet]}
}
// The caller must compute real rent minima for these fixed lengths.
// The actor and authority roles have no data; the token executable is
// separately checked by the runtime. No caller-supplied rent instruction.
type MinRent=[u64;9];
fn activation_start(unix:i64)->R<u64>{
    let t=u64::try_from(unix).map_err(|_|())?;need(valid_start(t))?;Ok(t)
}
fn relative_time(unix:i64,start:u64)->R<u64>{
    need(valid_start(start))?;
    sub(u64::try_from(unix).map_err(|_|())?,start)
}
fn decode_action(ix:&[u8])->R<Action>{
    match (ix.first(),ix.len()){
        (Some(1),17)=>Ok(Action::Deposit(read(ix,1),read(ix,9))),
        (Some(2),9)=>Ok(Action::Claim(read(ix,1))),
        (Some(3),9)=>Ok(Action::Request(read(ix,1))),
        (Some(4),9)=>Ok(Action::Exit(read(ix,1))),
        _=>Err(()),
    }
}
fn shape(e:&Expected,a:&[Account],rent:&MinRent)->R<()>{
    need(a.len()==9)?;
    let keys=e.keys();
    let lengths=[0,FARM_LEN,0,82,165,165,165,0,WALLET_LEN];
    for (i,x) in a.iter().enumerate(){
        need(x.key==keys[i]&&x.key!=PROGRAM&&x.key!=SYSTEM&&!keys[..i].contains(&x.key))?;
        need(x.signer==(i==ACTOR)&&x.executable==(i==TOKEN_I))?;
        if i!=ACTOR{need(x.writable==matches!(i,FARM|PRINCIPAL|REWARDS|USER|WALLET))?;}
        if i==TOKEN_I{need(x.data.len()<=MAX_EXECUTABLE)?;}
        else{need(x.data.len()==lengths[i])?;}
        if matches!(i,FARM|MINT_I|PRINCIPAL|REWARDS|USER|WALLET){
            need(rent[i]>0&&x.lamports>=rent[i])?;
        }
    }
    need(a[ACTOR].owner==SYSTEM&&a[ACTOR].lamports>0&&a[AUTH].owner==SYSTEM)?;
    need(a[FARM].owner==PROGRAM&&a[WALLET].owner==PROGRAM)
}
fn none(b:&[u8],i:usize)->bool{b[i..i+4]==[0;4]}
fn mint(a:&Account)->R<u64>{
    need(a.owner==TOKEN&&a.lamports>0&&a.data.len()==82)?;
    let b=a.data;
    need(b[44]==DECIMALS&&b[45]==1&&none(b,0)&&none(b,46))?;
    Ok(read(b,36))
}
fn token(a:&Account,authority:Key)->R<u64>{
    need(a.owner==TOKEN&&a.lamports>0&&a.data.len()==165)?;
    let b=a.data;
    need(b[..32]==MINT&&b[32..64]==authority&&b[108]==1&&none(b,72)&&
        none(b,109)&&read(b,121)==0&&none(b,129))?;
    Ok(read(b,64))
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Leg{from:usize,to:usize,signer:usize,amount:u64}
impl Leg{
    fn wire(&self)->[u8;10]{
        let mut b=[0;10];b[0]=12;put(&mut b,1,self.amount);b[9]=DECIMALS;b
    }
}
#[derive(Debug,PartialEq,Eq)]
struct Prepared{plan:Plan,legs:Vec<Leg>,balances:[u64;3]}
fn prepare(e:&Expected,a:&[Account],ix:&[u8],unix:i64,rent:&MinRent)->R<Prepared>{
    let action=decode_action(ix)?;
    shape(e,a,rent)?;
    let f=Farm::decode(a[FARM].data)?;
    let supply=mint(&a[MINT_I])?;
    let pb=token(&a[PRINCIPAL],e.authority)?;
    let rb=token(&a[REWARDS],e.authority)?;
    let ub=token(&a[USER],e.actor)?;
    need(u128::from(pb)+u128::from(rb)+u128::from(ub)<=u128::from(supply))?;
    // Physical reserve must cover the entire fixed campaign liability.
    // Surplus cannot change modeled free rewards or principal claims.
    need(pb>=f.principal&&rb>=add(f.free,f.reserved)?)?;
    let w=if a[WALLET].data.iter().all(|&x|x==0){
        need(matches!(action,Action::Deposit(..)))?;None
    }else{Some(Wallet::decode(a[WALLET].data)?)};
    let elapsed=relative_time(unix,f.start)?;
    let p=plan(f,w,e.actor,a[ACTOR].signer,elapsed,action)?;
    let mut balances=[pb,rb,ub];
    let mut legs=Vec::with_capacity(2);
    for (from,to,amount) in [(USER,PRINCIPAL,p.principal_in),(PRINCIPAL,USER,p.principal_out),(REWARDS,USER,p.reward_out)]{
        if amount==0{continue;}
        balances[from-PRINCIPAL]=sub(balances[from-PRINCIPAL],amount)?;
        balances[to-PRINCIPAL]=add(balances[to-PRINCIPAL],amount)?;
        legs.push(Leg{from,to,signer:if from==USER{ACTOR}else{AUTH},amount});
    }
    need(balances[0]>=p.farm.principal&&balances[1]>=add(p.farm.free,p.farm.reserved)?)?;
    // Exact transfer projection preserves physical surplus on both vaults.
    need(sub(pb,read(a[FARM].data,24))?==sub(balances[0],p.farm.principal)?)?;
    need(sub(rb,sub(BUDGET,read(a[FARM].data,48))?)?==sub(balances[1],add(p.farm.free,p.farm.reserved)?)?)?;
    Ok(Prepared{plan:p,legs,balances})
}
// Called before ledger writeback. Reject incomplete transfers, unexpected
// state mutations and metadata changes. Actual transaction rollback remains
// a runtime guarantee to be tested. This host model borrows executable bytes;
// a future adapter must bound copies and match read-only executable identity.
fn verify_post(e:&Expected,before:&[Account],after:&[Account],ix:&[u8],unix:i64,rent:&MinRent)->R<Prepared>{
    let p=prepare(e,before,ix,unix,rent)?;
    shape(e,after,rent)?;
    for (i,(a,b)) in before.iter().zip(after).enumerate(){
        need(a.key==b.key&&a.owner==b.owner&&a.lamports==b.lamports&&a.signer==b.signer&&
            a.writable==b.writable&&a.executable==b.executable&&a.data.len()==b.data.len())?;
        if (PRINCIPAL..=USER).contains(&i){
            need(a.data[..64]==b.data[..64]&&a.data[72..]==b.data[72..]&&read(b.data,64)==p.balances[i-PRINCIPAL])?;
        }else{need(a.data==b.data)?;}
    }
    Ok(p)
}
include!("native-lifecycle.rs");
include!("native-terminal.rs");
#[cfg(test)]
mod tests{
    use super::*;
    const RENT:MinRent=[0,100,0,100,100,100,100,0,100];
    const OWNER:Key=[21;32];
    fn expected()->Expected{Expected{actor:OWNER,farm:[22;32],authority:[23;32],principal:[24;32],
        rewards:[25;32],user:[26;32],wallet:[27;32]}}
    fn token_bytes(authority:Key,n:u64)->Vec<u8>{
        let mut b=vec![0;165];b[..32].copy_from_slice(&MINT);b[32..64].copy_from_slice(&authority);
        put(&mut b,64,n);b[108]=1;b
    }
    fn mint_bytes()->Vec<u8>{let mut b=vec![0;82];put(&mut b,36,BUDGET+4*WALLET_MAX);b[44]=6;b[45]=1;b}
    struct Fixture{e:Expected,data:[Vec<u8>;9]}
    impl Fixture{
        fn new()->Self{
            let e=expected();let data=[vec![],Farm::funded().encode().to_vec(),vec![],mint_bytes(),
                token_bytes(e.authority,7),token_bytes(e.authority,BUDGET+11),token_bytes(e.actor,2*WALLET_MAX),
                vec![1,2,3],vec![0;WALLET_LEN]];
            Self{e,data}
        }
        fn views(&self)->[Account<'_>;9]{
            let keys=self.e.keys();
            let owners=[SYSTEM,PROGRAM,SYSTEM,TOKEN,TOKEN,TOKEN,TOKEN,[29;32],PROGRAM];
            std::array::from_fn(|i|Account{key:keys[i],owner:owners[i],lamports:1000,signer:i==ACTOR,
                writable:matches!(i,ACTOR|FARM|PRINCIPAL|REWARDS|USER|WALLET),executable:i==TOKEN_I,data:&self.data[i]})
        }
        fn apply(&mut self,ix:&[u8],t:i64)->Prepared{
            let p=prepare(&self.e,&self.views(),ix,t,&RENT).unwrap();
            let mut after=Self{e:self.e,data:self.data.clone()};
            for (i,n) in p.balances.iter().enumerate(){put(&mut after.data[PRINCIPAL+i],64,*n);}
            assert_eq!(verify_post(&self.e,&self.views(),&after.views(),ix,t,&RENT),Ok(p));
            let p=prepare(&self.e,&self.views(),ix,t,&RENT).unwrap();
            after.data[FARM]=p.plan.farm.encode().to_vec();after.data[WALLET]=p.plan.wallet.encode().to_vec();
            *self=after;p
        }
    }
    fn ix(tag:u8,id:u64,n:u64)->Vec<u8>{
        let mut b=vec![tag];b.extend_from_slice(&id.to_le_bytes());if tag==1{b.extend_from_slice(&n.to_le_bytes());}b
    }
    #[test]fn v2_wire_and_clock(){
        for n in [0,5,255]{assert!(decode_action(&[n]).is_err());}
        assert!(decode_action(&ix(1,0,MIN)[..16]).is_err());
        let mut long=ix(2,0,0);long.push(0);assert!(decode_action(&long).is_err());
        assert_eq!(relative_time(START,START as u64),Ok(0));assert_eq!(relative_time(START+DELAY as i64,START as u64),Ok(DELAY));
        assert!(relative_time(START-1,START as u64).is_err());assert!(relative_time(i64::MIN,START as u64).is_err());
        assert_eq!(relative_time(START+100,START as u64+100),Ok(0));
        assert!(activation_start(0).is_err());assert!(activation_start(i64::MIN).is_err());assert!(activation_start(i64::MAX).is_err());
    }
    #[test]fn v2_admission_roles(){
        let f=Fixture::new();let d=ix(1,0,MIN);
        let reject=|a:&[Account]|assert!(prepare(&f.e,a,&d,START,&RENT).is_err());
        reject(&f.views()[..8]);
        for i in 0..9{
            let mut a=f.views();a[i].key=[31;32];reject(&a);
            let mut a=f.views();a[i].signer=!a[i].signer;reject(&a);
            let mut a=f.views();a[i].executable=!a[i].executable;reject(&a);
            if i!=ACTOR{let mut a=f.views();a[i].writable=!a[i].writable;reject(&a);}
        }
        for i in [FARM,MINT_I,PRINCIPAL,REWARDS,USER,WALLET]{
            let mut a=f.views();a[i].lamports=99;reject(&a);
            let mut a=f.views();a[i].owner=[31;32];reject(&a);
            let mut a=f.views();a[i].data=&[];reject(&a);
        }
        let mut a=f.views();a[ACTOR].owner=PROGRAM;reject(&a);
        let mut a=f.views();a[AUTH].owner=PROGRAM;reject(&a);
        let mut e=f.e;e.wallet=e.farm;
        let mut a=f.views();a[WALLET].key=e.farm;
        assert!(prepare(&e,&a,&d,START,&RENT).is_err());
        assert!(prepare(&f.e,&f.views(),&d,START-1,&RENT).is_err());
        assert!(prepare(&f.e,&f.views(),&d,START+DURATION as i64,&RENT).is_err());
    }
    #[test]fn v2_mint_and_vault_policy(){
        let d=ix(1,0,MIN);
        for (role,offset,value) in [(MINT_I,0,1),(MINT_I,44,9),(MINT_I,45,0),(MINT_I,46,1),
            (PRINCIPAL,0,1),(REWARDS,32,1),(USER,72,1),(USER,108,2),(REWARDS,109,1),
            (PRINCIPAL,121,1),(REWARDS,129,1)]{
            let mut f=Fixture::new();f.data[role][offset]=value;
            assert!(prepare(&f.e,&f.views(),&d,START,&RENT).is_err());
        }
        for (role,n) in [(REWARDS,BUDGET-1),(USER,MIN-1),(PRINCIPAL,u64::MAX)]{
            let mut f=Fixture::new();put(&mut f.data[role],64,n);
            assert!(prepare(&f.e,&f.views(),&d,START,&RENT).is_err());
        }
    }
    #[test]fn v2_exact_transfer_and_delay(){
        let mut f=Fixture::new();
        let p=f.apply(&ix(1,0,MIN),START);
        assert_eq!(p.legs,vec![Leg{from:USER,to:PRINCIPAL,signer:ACTOR,amount:MIN}]);
        assert_eq!(p.legs[0].wire(),[12,0,184,100,217,69,0,0,0,6]);
        assert_eq!(p.balances,[MIN+7,BUDGET+11,2*WALLET_MAX-MIN]);
        let reject=|f:&Fixture,ix:&[u8],t|assert!(prepare(&f.e,&f.views(),ix,t,&RENT).is_err());
        reject(&f,&ix(1,1,MIN),START);
        reject(&f,&ix(4,0,0),START+DELAY as i64);
        let p=f.apply(&ix(3,0,0),START);
        assert_eq!(p.plan.ready,Some(DELAY));assert!(p.legs.is_empty());
        reject(&f,&ix(3,0,0),START+1);
        let p=f.apply(&ix(2,0,0),START+86400);
        assert_eq!(p.legs,vec![Leg{from:REWARDS,to:USER,signer:AUTH,amount:300_000_000}]);
        reject(&f,&ix(2,0,0),START+86400);
        reject(&f,&ix(2,0,0),START+86399);
        reject(&f,&ix(4,0,0),START+DELAY as i64-1);
        let p=f.apply(&ix(4,0,0),START+DELAY as i64);
        assert_eq!(p.legs,vec![Leg{from:PRINCIPAL,to:USER,signer:AUTH,amount:MIN},
            Leg{from:REWARDS,to:USER,signer:AUTH,amount:1_800_000_000}]);
        assert_eq!(p.balances,[7,BUDGET+11-2_100_000_000,2*WALLET_MAX+2_100_000_000]);
        reject(&f,&ix(4,0,0),START+DELAY as i64);
        let p=f.apply(&ix(1,1,WALLET_MAX),START+DELAY as i64);
        assert_eq!(p.plan.wallet.id,1);reject(&f,&ix(2,0,0),START+DELAY as i64+1);
    }
    #[test]fn v2_post_cpi_and_deficit_rejection(){
        let mut f=Fixture::new();f.apply(&ix(1,0,MIN),START);f.apply(&ix(3,0,0),START);
        let exit=ix(4,0,0);let t=START+DELAY as i64;
        let p=prepare(&f.e,&f.views(),&exit,t,&RENT).unwrap();
        let mut a=Fixture{e:f.e,data:f.data.clone()};
        // Only first leg executed: must never accept or write new state.
        put(&mut a.data[PRINCIPAL],64,7);put(&mut a.data[USER],64,2*WALLET_MAX);
        assert!(verify_post(&f.e,&f.views(),&a.views(),&exit,t,&RENT).is_err());
        for (i,n) in p.balances.iter().enumerate(){put(&mut a.data[PRINCIPAL+i],64,*n);}
        assert!(verify_post(&f.e,&f.views(),&a.views(),&exit,t,&RENT).is_ok());
        for (role,offset) in [(USER,108),(WALLET,8),(FARM,8),(TOKEN_I,0),(MINT_I,36)]{
            let mut b=Fixture{e:a.e,data:a.data.clone()};b.data[role][offset]^=1;
            assert!(verify_post(&f.e,&f.views(),&b.views(),&exit,t,&RENT).is_err());
        }
        let mut b=a.views();b[USER].lamports+=1;
        assert!(verify_post(&f.e,&f.views(),&b,&exit,t,&RENT).is_err());
        put(&mut f.data[PRINCIPAL],64,MIN-1);
        assert!(prepare(&f.e,&f.views(),&exit,t,&RENT).is_err());
    }
}
