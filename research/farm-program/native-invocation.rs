//! Host-side candidate for the runtime invocation boundary. No Solana SDK,
//! syscalls, CPI or authenticated runtime inputs yet. A future entrypoint
//! MUST derive Expected from the executing program, canonical PDA bumps,
//! immutable mint and actual signer (never accept it as instruction data).
use super::*;
#[cfg(feature = "runtime")]
mod runtime_entry { include!("runtime-entry.rs"); }
type Key=[u8;32];
const SYSTEM:Key=[0;32];
const PROGRAM:Key=[9;32];
const MINT:Key={let mut k=[0;32];k[31]=1;k};
const TOKEN:Key=[6,221,246,225,215,101,161,147,217,203,225,70,206,235,121,172,
    28,180,133,237,95,91,55,145,58,140,245,133,126,255,0,169];
const ACTOR:usize=0; const FARM:usize=1; const AUTH:usize=2;
const MINT_I:usize=3; const PRINCIPAL:usize=4; const REWARDS:usize=5;
const USER:usize=6; const TOKEN_I:usize=7; const POS:usize=8;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Account<'a>{
    key:Key,owner:Key,lamports:u64,signer:bool,writable:bool,executable:bool,data:&'a[u8],
}
// Canonical addresses produced by the trusted adapter, not by this module.
#[derive(Clone,Copy)]
struct Expected {
    farm_id:u64,actor:Key,farm:Key,authority:Key,principal:Key,rewards:Key,user:Key,
    position:Option<Key>,
}
fn require(b:bool)->R<()>{if b{Ok(())}else{Err(())}}
// Allocation-free shape check used BEFORE copying runtime account data.
// For the one executable role, return true to request a hash/length
// snapshot rather than a byte-vector copy. Never apply this to mutable data.
#[derive(Clone,Copy)]
enum SnapshotLayout { Bootstrap, Ordinary, EmptyPosition }
const MAX_EXECUTABLE_ACCOUNT_DATA:usize=10*1024*1024;
fn snapshot_policy(layout:SnapshotLayout,count:usize,i:usize,len:usize,executable:bool)->R<bool>{
    require(match layout{
        SnapshotLayout::Bootstrap=>count==6,
        SnapshotLayout::Ordinary=>count==8 || count==9,
        SnapshotLayout::EmptyPosition=>count==9,
    })?;
    require(i<count)?;
    if i==TOKEN_I && !matches!(layout,SnapshotLayout::Bootstrap){
        require(executable && len<=MAX_EXECUTABLE_ACCOUNT_DATA)?;
        return Ok(true)
    }
    require(!executable)?;
    let expected=match i{
        ACTOR|AUTH=>0,
        FARM=>if matches!(layout,SnapshotLayout::Bootstrap){0}else{88},
        MINT_I=>82,
        PRINCIPAL|REWARDS=>if matches!(layout,SnapshotLayout::Bootstrap){0}else{165},
        USER=>165,
        POS=>if matches!(layout,SnapshotLayout::EmptyPosition){0}else{81},
        _=>return Err(()),
    };
    require(len==expected)?;
    Ok(false)
}

fn decode_instruction(b:&[u8])->R<Action>{
    match (b.first(),b.len()){
        (Some(0),9)=>Ok(Action::Fund(read(b,1))),
        (Some(1),17)=>Ok(Action::Deposit(read(b,1),read(b,9))),
        (Some(2),9)=>Ok(Action::Exit(read(b,1))),
        _=>Err(()),
    }
}
fn data_account(a:&Account,owner:Key,len:usize)->R<()>{
    require(a.owner==owner && !a.executable && a.lamports>0 && a.data.len()==len)
}
fn none(b:&[u8],offset:usize)->bool{b[offset..offset+4]==[0;4]}
fn mint(a:&Account)->R<u64>{
    data_account(a,TOKEN,82)?;
    let b=a.data;
    require(b[44]==0 && b[45]==1 && none(b,0) && none(b,46))?;
    Ok(read(b,36))
}
fn token(a:&Account,authority:Key)->R<u64>{
    data_account(a,TOKEN,165)?;
    let b=a.data;
    require(b[..32]==MINT && b[32..64]==authority && b[108]==1 &&
        none(b,72) && none(b,109) && read(b,121)==0 && none(b,129))?;
    Ok(read(b,64))
}
// Account role order is fixed. Fund has no position; deposit requires a
// freshly created, zeroed, program-owned position account; exit needs the
// existing account. Rent exemption, fresh creation and PDA derivation are
// still runtime adapter obligations. No administrative action exists.
fn prepare(e:&Expected,a:&[Account],ix:&[u8],slot:u64)->R<Plan>{
    let action=decode_instruction(ix)?;
    let deposit=matches!(&action,Action::Deposit(..));
    let has_pos=!matches!(&action,Action::Fund(_));
    require(e.position.is_some()==has_pos && a.len()==if has_pos{9}else{8})?;
    let keys=[e.actor,e.farm,e.authority,MINT,e.principal,e.rewards,e.user,TOKEN];
    for (i,x) in a.iter().enumerate(){
        let k=if i==POS{e.position.ok_or(())?}else{keys[i]};
        require(x.key==k && x.key!=PROGRAM && x.key!=SYSTEM &&
            a[..i].iter().all(|other|other.key!=x.key))?;
        require(x.signer==(i==ACTOR))?;
        if i!=ACTOR {
            require(x.writable==matches!(i,FARM|PRINCIPAL|REWARDS|USER|POS))?;
        }
        require(x.executable==(i==TOKEN_I))?;
    }
    data_account(&a[ACTOR],SYSTEM,0)?;
    require(a[AUTH].owner==SYSTEM && a[AUTH].data.is_empty())?;
    data_account(&a[FARM],PROGRAM,88)?;
    let f=Farm::decode(a[FARM].data)?;
    require(f.id==e.farm_id)?;
    let supply=mint(&a[MINT_I])?;
    let pb=token(&a[PRINCIPAL],e.authority)?;
    let rb=token(&a[REWARDS],e.authority)?;
    let ub=token(&a[USER],e.actor)?;
    require((pb as u128)+(rb as u128)+(ub as u128)<=supply as u128)?;
    require(pb>=f.principal && rb>=add(f.free,f.reserved)?)?;
    let p=if has_pos{
        data_account(&a[POS],PROGRAM,81)?;
        if deposit {require(a[POS].data.iter().all(|&x|x==0))?;None}
        else {Some(Position::decode(a[POS].data)?)}
    }else{None};
    let plan=plan(f,action,e.actor,true,slot,p)?;
    // Reject physical insufficiency or overflow before any token leg.
    projected_balances([pb,rb,ub],&plan.transfers)?;
    Ok(plan)
}
// Fixed SystemInstruction ABI (legacy bincode enum discriminant u32 LE).
// Reviewed against checksum-bound solana-system-interface 1.0.0 source.
// No new SDK dependency, generic dispatcher, or arbitrary CPI instruction.
fn position_transfer_data(n:u64)->[u8;12]{
    let mut b=[0;12];b[..4].copy_from_slice(&2u32.to_le_bytes());write(&mut b,4,n);b
}
fn position_allocate_data()->[u8;12]{
    let mut b=[0;12];b[..4].copy_from_slice(&8u32.to_le_bytes());write(&mut b,4,81);b
}
fn position_assign_data()->[u8;36]{
    let mut b=[0;36];b[..4].copy_from_slice(&1u32.to_le_bytes());b[4..].copy_from_slice(&PROGRAM);b
}
// Predict only the allowed rent funding/assignment of a canonical empty
// system-owned position. Reuse the full existing prepare gate on the exact
// projected account views BEFORE executing any System Program CPI.
fn position_creation(e:&Expected,a:&[Account],ix:&[u8],slot:u64,
    min_pos:u64,min_actor:u64)->R<(u64,u64,u64)>{
    require(matches!(decode_instruction(ix)?,Action::Deposit(..)) && a.len()==9)?;
    let p=&a[POS];
    require(p.key==e.position.ok_or(())? && p.owner==SYSTEM &&
        p.data.is_empty() && !p.executable && !p.signer && p.writable)?;
    require(a[ACTOR].writable && min_pos>0)?;
    let due=min_pos.saturating_sub(p.lamports);
    let remaining=sub(a[ACTOR].lamports,due)?;
    require(remaining>0 && remaining>=min_actor)?;
    let funded=add(p.lamports,due)?;
    let blank=[0;81];
    let mut projected=a.to_vec();
    projected[ACTOR].lamports=remaining;
    projected[POS].lamports=funded;
    projected[POS].owner=PROGRAM;
    projected[POS].data=&blank;
    prepare(e,&projected,ix,slot)?;
    Ok((due,remaining,funded))
}
// Local-only, permissionless one-time initialization of an exact fixture.
// No caller-selected terms, admin role, live mint, or change to the ledger
// transition model. Different production terms require a separate review.
const LOCAL_FARM_ID:u64=0;
const LOCAL_START:u64=20;
const LOCAL_END:u64=60;
const LOCAL_RATE_NUM:u64=1;
const LOCAL_RATE_DEN:u64=100;
const INIT_TARGETS:[usize;3]=[FARM,PRINCIPAL,REWARDS];
const INIT_SIZES:[usize;3]=[88,165,165];
struct InitPlan {
    farm:Farm, due:[u64;3], funded:[u64;3], remaining:u64,
}
fn initialization_plan(expected:&[Key;6],a:&[Account],slot:u64,
    minimum:[u64;3],min_actor:u64)->R<InitPlan>{
    require(a.len()==6 && expected[MINT_I]==MINT && slot<=LOCAL_START)?;
    for (i,x) in a.iter().enumerate(){
        require(x.key==expected[i] && x.key!=SYSTEM && x.key!=PROGRAM && x.key!=TOKEN &&
            a[..i].iter().all(|other|other.key!=x.key))?;
        require(x.signer==(i==ACTOR) && !x.executable)?;
        require(x.writable==matches!(i,ACTOR|FARM|PRINCIPAL|REWARDS))?;
    }
    data_account(&a[ACTOR],SYSTEM,0)?;
    require(a[AUTH].owner==SYSTEM && a[AUTH].data.is_empty())?;
    mint(&a[MINT_I])?;
    let mut due=[0;3];let mut funded=[0;3];let mut remaining=a[ACTOR].lamports;
    require(min_actor>0)?;
    for (j,&i) in INIT_TARGETS.iter().enumerate(){
        let x=&a[i];
        require(x.owner==SYSTEM && x.data.is_empty() && minimum[j]>0)?;
        due[j]=minimum[j].saturating_sub(x.lamports);
        funded[j]=add(x.lamports,due[j])?;
        remaining=sub(remaining,due[j])?;
    }
    require(remaining>=min_actor)?;
    let farm=Farm{id:LOCAL_FARM_ID,start:LOCAL_START,end:LOCAL_END,
        num:LOCAL_RATE_NUM,den:LOCAL_RATE_DEN,slot:LOCAL_START,next:0,
        principal:0,free:0,reserved:0};
    farm.check()?;
    Ok(InitPlan{farm,due,funded,remaining})
}
// Only these fixed account sizes and program owners can be requested by
// the initialization adapter. No user-supplied CPI data.
fn init_allocate_data(size:usize)->R<[u8;12]>{
    require(size==88 || size==165)?;
    let mut b=[0;12];b[..4].copy_from_slice(&8u32.to_le_bytes());write(&mut b,4,size as u64);Ok(b)
}
fn init_assign_data(owner:Key)->R<[u8;36]>{
    require(owner==PROGRAM || owner==TOKEN)?;
    let mut b=[0;36];b[..4].copy_from_slice(&1u32.to_le_bytes());b[4..].copy_from_slice(&owner);Ok(b)
}
// SPL Token InitializeAccount3: fixed two-account instruction with the
// canonical vault authority in data (legacy token-v4.0.0 wire ABI).
fn vault_initialize_data(authority:Key)->[u8;33]{
    let mut b=[0;33];b[0]=18;b[1..].copy_from_slice(&authority);b
}
fn initialized_vault_bytes(authority:Key)->[u8;165]{
    let mut b=[0;165];b[..32].copy_from_slice(&MINT);
    b[32..64].copy_from_slice(&authority);b[108]=1;b
}
fn role(s:&str)->R<usize>{
    match s{"principal"=>Ok(0),"rewards"=>Ok(1),"user"=>Ok(2),_=>Err(())}
}
fn projected_balances(mut balances:[u64;3],transfers:&[Transfer])->R<[u64;3]>{
    for &(from,to,n) in transfers {
        let i=role(from)?;let j=role(to)?;
        require(i!=j && n>0)?;
        balances[i]=sub(balances[i],n)?;
        balances[j]=add(balances[j],n)?;
    }
    Ok(balances)
}
// The future entrypoint must run this after all CPI legs but BEFORE account
// writeback. It must return an error on any mismatch so Solana rolls back
// the entire transaction. This pure comparison itself cannot enforce rollback.
fn verify_post(e:&Expected,before:&[Account],after:&[Account],ix:&[u8],slot:u64)->R<Plan>{
    let plan=prepare(e,before,ix,slot)?;
    require(after.len()==before.len())?;
    let amounts=projected_balances([read(before[PRINCIPAL].data,64),
        read(before[REWARDS].data,64),read(before[USER].data,64)],&plan.transfers)?;
    for (i,(a,b)) in before.iter().zip(after).enumerate(){
        require(a.key==b.key && a.owner==b.owner && a.lamports==b.lamports &&
            a.signer==b.signer && a.writable==b.writable && a.executable==b.executable &&
            a.data.len()==b.data.len())?;
        if (PRINCIPAL..=USER).contains(&i){
            require(a.data[..64]==b.data[..64] && a.data[72..]==b.data[72..] &&
                read(b.data,64)==amounts[i-PRINCIPAL])?;
        }else{require(a.data==b.data)?;}
    }
    // Exact transfers plus unchanged metadata preserve uncredited surplus.
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn terms()->Farm{Farm{id:0,start:10,end:20,num:1,den:100,slot:10,next:0,
        principal:0,free:30,reserved:0}}
    fn fixture()->Expected{Expected{farm_id:0,actor:[11;32],farm:[12;32],
        authority:[13;32],principal:[14;32],rewards:[15;32],user:[16;32],
        position:Some([17;32])}}
    fn mint_bytes()->[u8;82]{let mut b=[0;82];write(&mut b,36,1000);b[45]=1;b}
    fn token_bytes(who:Key,n:u64)->[u8;165]{
        let mut b=[0;165];b[..32].copy_from_slice(&MINT);
        b[32..64].copy_from_slice(&who);write(&mut b,64,n);b[108]=1;b
    }
    fn account(key:Key,owner:Key,data:&[u8],writable:bool)->Account<'_>{
        Account{key,owner,data,writable,signer:false,executable:false,lamports:10_000_000}
    }
    fn accounts<'a>(e:&Expected,f:&'a[u8],m:&'a[u8],p:&'a[u8],r:&'a[u8],
        u:&'a[u8],pos:&'a[u8])->Vec<Account<'a>>{
        let mut a=vec![account(e.actor,SYSTEM,&[],true),account(e.farm,PROGRAM,f,true),
            account(e.authority,SYSTEM,&[],false),account(MINT,TOKEN,m,false),
            account(e.principal,TOKEN,p,true),account(e.rewards,TOKEN,r,true),
            account(e.user,TOKEN,u,true),account(TOKEN,[18;32],&[],false)];
        a[ACTOR].signer=true;a[TOKEN_I].executable=true;
        if let Some(k)=e.position{a.push(account(k,PROGRAM,pos,true));}a
    }
    fn instruction(tag:u8,id:u64,n:u64)->Vec<u8>{
        let mut b=vec![tag];b.extend(id.to_le_bytes());
        if tag==1{b.extend(n.to_le_bytes());}b
    }
    #[test]fn position_creation_projects_rent_and_reuses_all_deposit_checks(){
        let e=fixture();let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,0);let r=token_bytes(e.authority,30);
        let u=token_bytes(e.actor,970);let blank=[0;81];
        let mut a=accounts(&e,&f,&m,&p,&r,&u,&blank);
        let ix=instruction(1,0,100);
        a[POS].owner=SYSTEM;a[POS].data=&[];a[POS].lamports=0;
        assert_eq!(position_creation(&e,&a,&ix,10,1_500_000,900_000),Ok((1_500_000,8_500_000,1_500_000)));
        a[POS].lamports=1_000_000;
        assert_eq!(position_creation(&e,&a,&ix,10,1_500_000,900_000),Ok((500_000,9_500_000,1_500_000)));
        a[POS].lamports=2_000_000;
        assert_eq!(position_creation(&e,&a,&ix,10,1_500_000,900_000),Ok((0,10_000_000,2_000_000)));
        let mut bad=a.clone();bad[POS].owner=PROGRAM;
        assert!(position_creation(&e,&bad,&ix,10,1_500_000,900_000).is_err());
        let mut bad=a.clone();bad[POS].data=&blank;
        assert!(position_creation(&e,&bad,&ix,10,1_500_000,900_000).is_err());
        let mut bad=a.clone();bad[POS].key=[99;32];
        assert!(position_creation(&e,&bad,&ix,10,1_500_000,900_000).is_err());
        let mut bad=a.clone();bad[ACTOR].writable=false;
        assert!(position_creation(&e,&bad,&ix,10,1_500_000,900_000).is_err());
        let mut bad=a.clone();bad[ACTOR].lamports=899_999;
        assert!(position_creation(&e,&bad,&ix,10,1_500_000,900_000).is_err());
        assert!(position_creation(&e,&a,&instruction(1,0,400),10,1_500_000,900_000).is_err());
        assert!(position_creation(&e,&a,&instruction(1,1,100),10,1_500_000,900_000).is_err());
        assert!(position_creation(&e,&a,&instruction(2,0,0),10,1_500_000,900_000).is_err());
    }
    #[test]fn position_creation_system_wire_bytes(){
        assert_eq!(position_transfer_data(513),[2,0,0,0,1,2,0,0,0,0,0,0]);
        assert_eq!(position_allocate_data(),[8,0,0,0,81,0,0,0,0,0,0,0]);
        let b=position_assign_data();
        assert_eq!(&b[..4],&[1,0,0,0]);assert_eq!(&b[4..],&PROGRAM);
    }
    #[test]fn initialization_requires_exact_empty_accounts_and_immutable_fixture_terms(){
        let e=fixture();let m=mint_bytes();
        let expected=[e.actor,e.farm,e.authority,MINT,e.principal,e.rewards];
        let mut a=[account(e.actor,SYSTEM,&[],true),account(e.farm,SYSTEM,&[],true),
            account(e.authority,SYSTEM,&[],false),account(MINT,TOKEN,&m,false),
            account(e.principal,SYSTEM,&[],true),account(e.rewards,SYSTEM,&[],true)];
        a[ACTOR].signer=true;a[FARM].lamports=0;a[PRINCIPAL].lamports=0;
        a[REWARDS].lamports=500_000;
        let minima=[1_500_000,2_000_000,2_000_000];
        let p=initialization_plan(&expected,&a,10,minima,900_000).unwrap();
        assert_eq!(p.due,[1_500_000,2_000_000,1_500_000]);
        assert_eq!(p.funded,minima);assert_eq!(p.remaining,5_000_000);
        assert_eq!((p.farm.id,p.farm.start,p.farm.end,p.farm.num,p.farm.den,p.farm.slot),
            (0,20,60,1,100,20));
        assert_eq!((p.farm.next,p.farm.principal,p.farm.free,p.farm.reserved),(0,0,0,0));
        assert!(initialization_plan(&expected,&a,21,minima,900_000).is_err());
        assert!(initialization_plan(&expected,&a[..5],10,minima,900_000).is_err());
        for i in 0..a.len(){
            let mut bad=a;bad[i].key=[99;32];
            assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
            let mut bad=a;bad[i].signer=!bad[i].signer;
            assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
            let mut bad=a;bad[i].writable=!bad[i].writable;
            assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
            let mut bad=a;bad[i].executable=true;
            assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        }
        let mut bad=a;bad[ACTOR].lamports=5_899_999;
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut bad=a;bad[FARM].owner=PROGRAM;
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut bad=a;bad[PRINCIPAL].data=&[0];
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut bad=a;bad[REWARDS].owner=TOKEN;
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut bad=a;bad[AUTH].data=&[0];
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut unsafe_mint=m;unsafe_mint[46]=1;
        let mut bad=a;bad[MINT_I].data=&unsafe_mint;
        assert!(initialization_plan(&expected,&bad,10,minima,900_000).is_err());
        let mut bad=a;let mut alias=expected;
        bad[REWARDS].key=bad[PRINCIPAL].key;alias[REWARDS]=bad[PRINCIPAL].key;
        assert!(initialization_plan(&alias,&bad,10,minima,900_000).is_err());
    }
    #[test]fn initialization_wire_and_empty_vault_bytes(){
        assert_eq!(init_allocate_data(88).unwrap(),[8,0,0,0,88,0,0,0,0,0,0,0]);
        assert_eq!(init_allocate_data(165).unwrap(),[8,0,0,0,165,0,0,0,0,0,0,0]);
        assert!(init_allocate_data(81).is_err());
        let assign=init_assign_data(TOKEN).unwrap();
        assert_eq!(&assign[..4],&[1,0,0,0]);assert_eq!(&assign[4..],&TOKEN);
        assert!(init_assign_data(SYSTEM).is_err());
        let authority=[13;32];let init=vault_initialize_data(authority);
        assert_eq!(init[0],18);assert_eq!(&init[1..],&authority);
        assert_eq!(initialized_vault_bytes(authority),token_bytes(authority,0));
    }
    #[test]fn snapshot_policy_bounds_every_non_executable_role(){
        for (layout,lengths) in [
            (SnapshotLayout::Bootstrap,&[0,0,0,82,0,0][..]),
            (SnapshotLayout::Ordinary,&[0,88,0,82,165,165,165,0][..]),
            (SnapshotLayout::Ordinary,&[0,88,0,82,165,165,165,0,81][..]),
            (SnapshotLayout::EmptyPosition,&[0,88,0,82,165,165,165,0,0][..]),
        ]{
            for (i,&len) in lengths.iter().enumerate(){
                let executable=i==TOKEN_I;
                assert_eq!(snapshot_policy(layout,lengths.len(),i,len,executable),Ok(executable));
                assert!(snapshot_policy(layout,lengths.len(),i,len,!executable).is_err());
                if !executable{
                    for bad in [len+1,65_536]{
                        assert!(snapshot_policy(layout,lengths.len(),i,bad,false).is_err());
                    }
                }
            }
        }
        assert!(snapshot_policy(SnapshotLayout::Bootstrap,8,0,0,false).is_err());
        assert!(snapshot_policy(SnapshotLayout::Ordinary,7,0,0,false).is_err());
        assert!(snapshot_policy(SnapshotLayout::EmptyPosition,8,0,0,false).is_err());
        assert!(snapshot_policy(SnapshotLayout::Ordinary,8,8,81,false).is_err());
    }
    #[test]fn executable_projection_is_only_the_bounded_token_role(){
        for len in [0,65_536,MAX_EXECUTABLE_ACCOUNT_DATA]{
            assert_eq!(snapshot_policy(SnapshotLayout::Ordinary,8,TOKEN_I,len,true),Ok(true));
        }
        assert!(snapshot_policy(SnapshotLayout::Ordinary,8,TOKEN_I,MAX_EXECUTABLE_ACCOUNT_DATA+1,true).is_err());
        assert!(snapshot_policy(SnapshotLayout::Ordinary,8,TOKEN_I,0,false).is_err());
        assert!(snapshot_policy(SnapshotLayout::Ordinary,8,USER,65_536,true).is_err());
    }
    #[test]fn canonical_instruction_lengths(){
        for (t,n) in [(0,9),(1,17),(2,9)]{
            let mut b=instruction(t,0,1);assert_eq!(b.len(),n);
            assert!(decode_instruction(&b).is_ok());b.push(0);
            assert!(decode_instruction(&b).is_err());b.truncate(n-1);
            assert!(decode_instruction(&b).is_err());
        }
        assert!(decode_instruction(&[]).is_err());
        assert!(decode_instruction(&[3;9]).is_err());
    }
    #[test]fn exact_deposit_and_early_exit_with_donations(){
        let e=fixture();let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,5);let r=token_bytes(e.authority,33);
        let u=token_bytes(e.actor,962);let blank=[0;81];
        let a=accounts(&e,&f,&m,&p,&r,&u,&blank);
        let ix=instruction(1,0,100);
        let pp=token_bytes(e.authority,105);let uu=token_bytes(e.actor,862);
        let b=accounts(&e,&f,&m,&pp,&r,&uu,&blank);
        let result=verify_post(&e,&a,&b,&ix,10).unwrap();
        assert_eq!(result.farm.principal,100);assert_eq!(result.farm.reserved,10);
        let nf=result.farm.encode();let pos=result.position.unwrap().encode();
        let a=accounts(&e,&nf,&m,&pp,&r,&uu,&pos);
        let ep=token_bytes(e.authority,5);let er=token_bytes(e.authority,28);
        let eu=token_bytes(e.actor,967);
        let b=accounts(&e,&nf,&m,&ep,&er,&eu,&pos);
        let end=verify_post(&e,&a,&b,&instruction(2,0,0),15).unwrap();
        assert_eq!(end.farm.principal,0);assert_eq!(end.farm.free,25);
        assert!(end.position.unwrap().closed);
    }
    #[test]fn exact_funding_and_reject_insufficient_tokens(){
        let mut e=fixture();e.position=None;let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,0);let r=token_bytes(e.authority,30);
        let u=token_bytes(e.actor,970);let a=accounts(&e,&f,&m,&p,&r,&u,&[]);
        let rr=token_bytes(e.authority,40);let uu=token_bytes(e.actor,960);
        let b=accounts(&e,&f,&m,&p,&rr,&uu,&[]);
        assert_eq!(verify_post(&e,&a,&b,&instruction(0,10,0),10).unwrap().farm.free,40);
        assert!(prepare(&e,&a,&instruction(0,971,0),10).is_err());
    }
    #[test]fn reject_substitution_alias_flags_and_uninitialized_position(){
        let e=fixture();let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,0);let r=token_bytes(e.authority,30);
        let u=token_bytes(e.actor,970);let blank=[0;81];
        let a=accounts(&e,&f,&m,&p,&r,&u,&blank);let ix=instruction(1,0,100);
        assert!(prepare(&e,&a,&ix,10).is_ok());
        for i in 0..a.len(){
            let mut b=a.clone();b[i].key=[99;32];assert!(prepare(&e,&b,&ix,10).is_err());
            let mut b=a.clone();b[i].signer=!b[i].signer;assert!(prepare(&e,&b,&ix,10).is_err());
            let mut b=a.clone();b[i].executable=!b[i].executable;assert!(prepare(&e,&b,&ix,10).is_err());
            if i!=ACTOR{let mut b=a.clone();b[i].writable=!b[i].writable;
                assert!(prepare(&e,&b,&ix,10).is_err());}
        }
        let mut alias=e;alias.rewards=e.principal;let mut b=a.clone();b[REWARDS].key=e.principal;
        assert!(prepare(&alias,&b,&ix,10).is_err());
        let mut b=a.clone();b[FARM].owner=SYSTEM;assert!(prepare(&e,&b,&ix,10).is_err());
        let mut nonzero=blank;nonzero[80]=1;let mut b=a.clone();b[POS].data=&nonzero;
        assert!(prepare(&e,&b,&ix,10).is_err());
        assert!(prepare(&e,&a[..8],&ix,10).is_err());
    }
    #[test]fn reject_unsafe_token_state_and_vault_deficit(){
        let e=fixture();let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,0);let r=token_bytes(e.authority,30);
        let u=token_bytes(e.actor,970);let blank=[0;81];
        let a=accounts(&e,&f,&m,&p,&r,&u,&blank);let ix=instruction(1,0,100);
        for off in [0,32,72,108,109,121,129]{
            let mut bad=r;bad[off]^=1;let mut b=a.clone();b[REWARDS].data=&bad;
            assert!(prepare(&e,&b,&ix,10).is_err());
        }
        for off in [0,44,45,46]{
            let mut bad=m;bad[off]^=1;let mut b=a.clone();b[MINT_I].data=&bad;
            assert!(prepare(&e,&b,&ix,10).is_err());
        }
        let deficit=token_bytes(e.authority,29);let mut b=a.clone();b[REWARDS].data=&deficit;
        assert!(prepare(&e,&b,&ix,10).is_err());
        let inflated=token_bytes(e.actor,971);let mut b=a.clone();b[USER].data=&inflated;
        assert!(prepare(&e,&b,&ix,10).is_err());
    }
    #[test]fn reject_inexact_cpi_and_non_amount_writes(){
        let e=fixture();let f=terms().encode();let m=mint_bytes();
        let p=token_bytes(e.authority,0);let r=token_bytes(e.authority,30);
        let u=token_bytes(e.actor,970);let blank=[0;81];
        let a=accounts(&e,&f,&m,&p,&r,&u,&blank);let ix=instruction(1,0,100);
        assert!(verify_post(&e,&a,&a,&ix,10).is_err());
        let pp=token_bytes(e.authority,100);let uu=token_bytes(e.actor,870);
        let b=accounts(&e,&f,&m,&pp,&r,&uu,&blank);
        assert!(verify_post(&e,&a,&b,&ix,10).is_ok());
        let wrong=token_bytes(e.authority,99);let mut c=b.clone();c[PRINCIPAL].data=&wrong;
        assert!(verify_post(&e,&a,&c,&ix,10).is_err());
        let mut modified=pp;modified[76]=1;let mut c=b.clone();c[PRINCIPAL].data=&modified;
        assert!(verify_post(&e,&a,&c,&ix,10).is_err());
        let mut c=b.clone();c[FARM].lamports+=1;assert!(verify_post(&e,&a,&c,&ix,10).is_err());
        let mut state=f;state[8]=1;let mut c=b.clone();c[FARM].data=&state;
        assert!(verify_post(&e,&a,&c,&ix,10).is_err());
    }
}
