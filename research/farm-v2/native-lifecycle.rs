// Pure V2 lifecycle admission. These functions consume runtime-derived
// canonical identities, signer flags, clock and rent, not caller assertions.
// Funding and creation remain atomic runtime obligations.
const BOOTSTRAP_TARGETS:[usize;3]=[FARM,PRINCIPAL,REWARDS];
const BOOTSTRAP_SIZES:[usize;3]=[FARM_LEN,165,165];
#[derive(Debug,PartialEq,Eq)]
struct BootstrapPlan{farm:Farm,due:[u64;3],funded:[u64;3],remaining:u64,user_after:u64}
fn bootstrap_keys(e:&Expected)->[Key;9]{let mut k=e.keys();k[WALLET]=SYSTEM;k}
fn bootstrap_plan(e:&Expected,a:&[Account],unix:i64,rent:&MinRent)->R<BootstrapPlan>{
    need(a.len()==9)?;
    let start=activation_start(unix)?; // exact runtime Clock, not an instruction argument
    let keys=bootstrap_keys(e);
    let lengths=[0,0,0,82,0,0,165,0,0];
    for(i,x)in a.iter().enumerate(){
        need(x.key==keys[i]&&x.key!=PROGRAM&&!keys[..i].contains(&x.key))?;
        need(x.signer==(i==ACTOR)&&x.executable==matches!(i,TOKEN_I|WALLET))?;
        need(x.writable==matches!(i,ACTOR|FARM|PRINCIPAL|REWARDS|USER))?;
        if matches!(i,TOKEN_I|WALLET){need(x.data.len()<=MAX_EXECUTABLE)?;}
        else{need(x.data.len()==lengths[i])?;}
    }
    need(a[ACTOR].owner==SYSTEM&&a[ACTOR].lamports>0&&a[AUTH].owner==SYSTEM)?;
    for i in [MINT_I,USER]{need(rent[i]>0&&a[i].lamports>=rent[i])?;}
    let supply=mint(&a[MINT_I])?;
    let user=token(&a[USER],e.actor)?;
    need(supply>=BUDGET&&user>=BUDGET&&user<=supply)?;
    let mut due=[0;3];let mut funded=[0;3];let mut remaining=a[ACTOR].lamports;
    need(rent[ACTOR]>0)?;
    for(j,&i)in BOOTSTRAP_TARGETS.iter().enumerate(){
        need(a[i].owner==SYSTEM&&rent[i]>0)?;
        due[j]=rent[i].saturating_sub(a[i].lamports);
        funded[j]=add(a[i].lamports,due[j])?;
        remaining=sub(remaining,due[j])?;
    }
    need(remaining>=rent[ACTOR])?;
    let farm=Farm{now:0,next:0,principal:0,free:BUDGET,reserved:0,paid:0,exposure:0,start};
    farm.check()?;
    Ok(BootstrapPlan{farm,due,funded,remaining,user_after:sub(user,BUDGET)?})
}
#[derive(Debug,PartialEq,Eq)]
struct WalletCreation{due:u64,funded:u64,remaining:u64}
fn wallet_creation_keys(e:&Expected)->[Key;4]{[e.actor,e.farm,e.wallet,SYSTEM]}
fn wallet_creation_plan(e:&Expected,a:&[Account],unix:i64,minimum:[u64;3])->R<WalletCreation>{
    need(a.len()==4)?;
    let keys=wallet_creation_keys(e);
    for(i,x)in a.iter().enumerate(){
        need(x.key==keys[i]&&x.key!=PROGRAM&&!keys[..i].contains(&x.key))?;
        need(x.signer==(i==0)&&x.executable==(i==3))?;
        // Farm may be writable in a composed creation+deposit transaction,
        // but the creation instruction itself never modifies its bytes.
        if i!=1{need(x.writable==matches!(i,0|2))?;}
    }
    need(a[0].owner==SYSTEM&&a[0].data.is_empty()&&a[0].lamports>0)?;
    need(a[1].owner==PROGRAM&&a[1].data.len()==FARM_LEN)?;
    need(a[2].owner==SYSTEM&&a[2].data.is_empty()&&a[3].data.len()<=MAX_EXECUTABLE)?;
    need(minimum.iter().all(|n|*n>0)&&a[1].lamports>=minimum[1])?;
    let f=Farm::decode(a[1].data)?;
    let elapsed=relative_time(unix,f.start)?;
    need(elapsed>=f.now&&elapsed<DURATION)?;
    let due=minimum[2].saturating_sub(a[2].lamports);
    let remaining=sub(a[0].lamports,due)?;
    need(remaining>=minimum[0])?;
    Ok(WalletCreation{due,funded:add(a[2].lamports,due)?,remaining})
}
fn system_transfer(n:u64)->[u8;12]{let mut b=[0;12];b[..4].copy_from_slice(&2u32.to_le_bytes());put(&mut b,4,n);b}
fn system_allocate(size:usize)->R<[u8;12]>{
    need(matches!(size,FARM_LEN|165|WALLET_LEN))?;
    let mut b=[0;12];b[..4].copy_from_slice(&8u32.to_le_bytes());put(&mut b,4,size as u64);Ok(b)
}
fn system_assign(owner:Key)->R<[u8;36]>{
    need(owner==PROGRAM||owner==TOKEN)?;
    let mut b=[0;36];b[..4].copy_from_slice(&1u32.to_le_bytes());b[4..].copy_from_slice(&owner);Ok(b)
}
fn vault_init_wire(authority:Key)->[u8;33]{let mut b=[0;33];b[0]=18;b[1..].copy_from_slice(&authority);b}
fn vault_bytes(authority:Key,n:u64)->[u8;165]{
    let mut b=[0;165];b[..32].copy_from_slice(&MINT);b[32..64].copy_from_slice(&authority);put(&mut b,64,n);b[108]=1;b
}
#[cfg(test)]
mod lifecycle_tests{
    use super::*;
    const RENTS:MinRent=[10,100,0,100,200,200,200,0,0];
    fn e()->Expected{Expected{actor:[21;32],farm:[22;32],authority:[23;32],principal:[24;32],rewards:[25;32],user:[26;32],wallet:[27;32]}}
    fn views<'a>(keys:&[Key;9],m:&'a[u8],u:&'a[u8])->[Account<'a>;9]{
        let owners=[SYSTEM,SYSTEM,SYSTEM,TOKEN,SYSTEM,SYSTEM,TOKEN,[29;32],[29;32]];
        let lamports=[1000,7,0,100,0,11,200,1,1];
        std::array::from_fn(|i|Account{key:keys[i],owner:owners[i],lamports:lamports[i],signer:i==ACTOR,
            writable:matches!(i,ACTOR|FARM|PRINCIPAL|REWARDS|USER),executable:matches!(i,TOKEN_I|WALLET),
            data:if i==MINT_I{m}else if i==USER{u}else{&[]}})
    }
    #[test]fn bootstrap_requires_exact_prefunding_and_empty_targets(){
        let e=e();let keys=bootstrap_keys(&e);
        let mut m=[0;82];put(&mut m,36,BUDGET+1);m[44]=6;m[45]=1;
        let mut u=vault_bytes(e.actor,BUDGET+1);
        let a=views(&keys,&m,&u);
        let p=bootstrap_plan(&e,&a,START-1,&RENTS).unwrap();
        assert_eq!(p.farm,Farm{start:(START-1) as u64,..Farm::funded()});assert_eq!(p.due,[93,200,189]);assert_eq!(p.funded,[100,200,200]);
        assert_eq!(p.remaining,518);assert_eq!(p.user_after,1);
        let later=bootstrap_plan(&e,&a,START+1,&RENTS).unwrap();
        assert_eq!(later.farm,Farm{start:(START+1) as u64,..Farm::funded()});
        assert!(bootstrap_plan(&e,&a,0,&RENTS).is_err());assert!(bootstrap_plan(&e,&a,i64::MAX,&RENTS).is_err());
        let mut bad=a;bad[FARM].owner=PROGRAM;assert!(bootstrap_plan(&e,&bad,START,&RENTS).is_err());
        let mut bad=a;bad[ACTOR].signer=false;assert!(bootstrap_plan(&e,&bad,START,&RENTS).is_err());
        let mut bad=a;bad[ACTOR].lamports=481;assert!(bootstrap_plan(&e,&bad,START,&RENTS).is_err());
        let mut bad=a;bad[REWARDS].key=bad[PRINCIPAL].key;assert!(bootstrap_plan(&e,&bad,START,&RENTS).is_err());
        put(&mut u,64,BUDGET-1);
        assert!(bootstrap_plan(&e,&views(&keys,&m,&u),START,&RENTS).is_err());
    }
    #[test]fn wallet_creation_is_canonical_funded_and_nonresettable(){
        let e=e();let keys=wallet_creation_keys(&e);let f=Farm::funded().encode();
        let a:[Account;4]=std::array::from_fn(|i|Account{key:keys[i],owner:if i==1{PROGRAM}else{SYSTEM},
            lamports:[1000,100,7,1][i],signer:i==0,writable:matches!(i,0|2),executable:i==3,
            data:if i==1{&f[..]}else{&[]}});
        assert!(wallet_creation_plan(&e,&a,START-1,[10,100,100]).is_err());
        let p=wallet_creation_plan(&e,&a,START,[10,100,100]).unwrap();
        assert_eq!(p,WalletCreation{due:93,funded:100,remaining:907});
        let mut b=a;b[1].writable=true;assert_eq!(wallet_creation_plan(&e,&b,START,[10,100,100]),Ok(p));
        let blank=[0;WALLET_LEN];let mut b=a;b[2].owner=PROGRAM;b[2].data=&blank;
        assert!(wallet_creation_plan(&e,&b,START,[10,100,100]).is_err());
        let mut b=a;b[2].key=[31;32];assert!(wallet_creation_plan(&e,&b,START,[10,100,100]).is_err());
        let mut b=a;b[0].signer=false;assert!(wallet_creation_plan(&e,&b,START,[10,100,100]).is_err());
        assert!(wallet_creation_plan(&e,&a,START+DURATION as i64,[10,100,100]).is_err());
    }
    #[test]fn lifecycle_wire_is_fixed(){
        assert_eq!(&system_transfer(7)[..4],&2u32.to_le_bytes());
        for size in BOOTSTRAP_SIZES.into_iter().chain([WALLET_LEN]){
            assert_eq!(read(&system_allocate(size).unwrap(),4),size as u64);
        }
        assert!(system_allocate(81).is_err());assert!(system_assign(SYSTEM).is_err());
        assert_eq!(&system_assign(PROGRAM).unwrap()[4..],&PROGRAM);
        let w=vault_init_wire([23;32]);assert_eq!(w[0],18);assert_eq!(&w[1..],&[23;32]);
    }
}
