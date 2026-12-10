// Local fixture adapter with atomic farm/vault and position creation.
// Closure and production configuration remain absent.
// Build is intentionally gated on a separately reviewed SDK lock and SBF toolchain.
use super::*;
#[cfg(not(feature = "modular-runtime"))]
use solana_program::{
    account_info::AccountInfo, clock::Clock, entrypoint::ProgramResult,
    instruction::{AccountMeta,Instruction}, program::{invoke,invoke_signed},
    program_error::ProgramError, pubkey::Pubkey, rent::Rent, sysvar::Sysvar,
};
#[cfg(not(feature = "modular-runtime"))]
solana_program::entrypoint!(process_instruction);

#[cfg(feature = "modular-runtime")]
use {
    solana_account_info::AccountInfo, solana_clock::Clock,
    solana_cpi::{invoke,invoke_signed},
    solana_instruction::{AccountMeta,Instruction},
    solana_program_error::{ProgramError,ProgramResult},
    solana_pubkey::Pubkey, solana_rent::Rent,
    solana_define_syscall::definitions::{
        sol_curve_validate_point,sol_get_clock_sysvar,sol_get_rent_sysvar,sol_sha256,
    },
};
#[cfg(all(feature = "modular-runtime", not(target_os = "solana")))]
compile_error!("modular Farm runtime requires actual SBF target; no host syscall stubs");
#[cfg(feature = "modular-runtime")]
solana_program_entrypoint::entrypoint!(process_instruction);

#[cfg(not(feature = "modular-runtime"))]
const ATA: Pubkey = solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
#[cfg(feature = "modular-runtime")]
const ATA: Pubkey = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

#[cfg(not(feature = "modular-runtime"))]
fn validate_actor_curve(key: &Pubkey) -> ProgramResult { check(key.is_on_curve()) }
#[cfg(feature = "modular-runtime")]
fn validate_actor_curve(key: &Pubkey) -> ProgramResult {
    // Exact 2.3.0 ABI and the reviewed Agave Edwards decompression
    // criterion. The third argument is a writable one-byte scratch.
    // Every nonzero return fails; signer authorization remains separate.
    let bytes = key.to_bytes();
    let mut scratch = 0u8;
    let status = unsafe { sol_curve_validate_point(0,bytes.as_ptr(),&mut scratch) };
    check(status == 0)
}
#[cfg(not(feature = "modular-runtime"))]
fn read_clock() -> Result<Clock,ProgramError> { Clock::get() }
#[cfg(not(feature = "modular-runtime"))]
fn read_rent() -> Result<Rent,ProgramError> { Rent::get() }
#[cfg(feature = "modular-runtime")]
fn read_clock() -> Result<Clock,ProgramError> {
    // Same initialized repr(C) buffer and status convention as pinned
    // impl_sysvar_get. Avoid reintroducing the rejected bincode feature.
    let mut value = Clock::default();
    let status = unsafe { sol_get_clock_sysvar((&mut value as *mut Clock).cast()) };
    if status == 0 { Ok(value) } else { Err(ProgramError::from(status)) }
}
#[cfg(feature = "modular-runtime")]
fn read_rent() -> Result<Rent,ProgramError> {
    let mut value = Rent::default();
    let status = unsafe { sol_get_rent_sysvar((&mut value as *mut Rent).cast()) };
    if status == 0 { Ok(value) } else { Err(ProgramError::from(status)) }
}
fn invalid(_:())->ProgramError { ProgramError::InvalidArgument }
fn check(b:bool)->ProgramResult { require(b).map_err(invalid) }
fn derive(seeds:&[&[u8]],program:&Pubkey)->Result<(Pubkey,u8),ProgramError>{
    Pubkey::try_find_program_address(seeds,program).ok_or(ProgramError::InvalidSeeds)
}
struct Snapshot {
    key:Key,owner:Key,lamports:u64,signer:bool,writable:bool,executable:bool,data:Vec<u8>,
    // Only the canonical read-only token executable is represented by
    // length + SHA-256. All other role bytes remain exact snapshots.
    executable_identity:Option<(usize,Key)>,
}
impl Snapshot {
    fn view(&self)->Account<'_>{
        Account{key:self.key,owner:self.owner,lamports:self.lamports,
            signer:self.signer,writable:self.writable,executable:self.executable,data:&self.data}
    }
}
#[cfg(not(feature = "modular-runtime"))]
fn hash_executable(data:&[u8])->Result<Key,ProgramError>{
    Ok(solana_program::hash::hash(data).to_bytes())
}
#[cfg(feature = "modular-runtime")]
fn hash_executable(data:&[u8])->Result<Key,ProgramError>{
    // Same one-slice ABI as pinned solana-sha256-hasher 2.3.0.
    // Hash directly from the borrowed input, not a heap copy.
    let values=[data];let mut digest=[0;32];
    let status=unsafe{sol_sha256(values.as_ptr().cast(),1,digest.as_mut_ptr())};
    if status==0{Ok(digest)}else{Err(ProgramError::from(status))}
}
fn capture(a:&[AccountInfo<'_>],layout:SnapshotLayout)->Result<Vec<Snapshot>,ProgramError>{
    // Validate the entire shape before allocating any snapshot or copying
    // any bytes. Program account identity/privileges are also checked
    // before hashing, so a substituted executable cannot force hashing.
    for (i,x) in a.iter().enumerate(){
        let code=snapshot_policy(layout,a.len(),i,x.data_len(),x.executable).map_err(invalid)?;
        if code{check(x.key.to_bytes()==TOKEN && !x.is_signer && !x.is_writable)?;}
    }
    a.iter().enumerate().map(|(i,x)|{
        let d=x.try_borrow_data()?;
        let code=snapshot_policy(layout,a.len(),i,d.len(),x.executable).map_err(invalid)?;
        let (data,executable_identity)=if code{
            (Vec::new(),Some((d.len(),hash_executable(&d)?)))
        }else{(d.to_vec(),None)};
        Ok(Snapshot{key:x.key.to_bytes(),owner:x.owner.to_bytes(),
            lamports:**x.try_borrow_lamports()?,signer:x.is_signer,writable:x.is_writable,
            executable:x.executable,data,executable_identity})
    }).collect()
}
fn matches_snapshot(x:&AccountInfo<'_>,p:&Snapshot)->ProgramResult{
    check(x.key.to_bytes()==p.key && x.owner.to_bytes()==p.owner &&
        x.lamports()==p.lamports && x.is_signer==p.signer &&
        x.is_writable==p.writable && x.executable==p.executable)?;
    let d=x.try_borrow_data()?;
    if let Some((len,digest))=p.executable_identity{
        check(x.key.to_bytes()==TOKEN && x.executable && !x.is_signer &&
            !x.is_writable && d.len()==len)?;
        check(hash_executable(&d)?==digest)
    }else{check(&**d==p.data.as_slice())}
}
// The only new lifecycle path is a deposit with a tenth account: the
// canonical read-only executable System Program. Existing 8/9-account
// genesis fixtures retain their exact prior admission and transfer rules.
fn create_position(program:&Pubkey,all:&[AccountInfo<'_>],e:&Expected,
    ix:&[u8],slot:u64,rent:&Rent,farm:&Pubkey,id:u64,pos_bump:u8)
    ->Result<Vec<Snapshot>,ProgramError>{
    check(all.len()==10)?;
    let a=&all[..9];let system=&all[9];
    check(system.key.to_bytes()==SYSTEM && system.executable && !system.is_writable && !system.is_signer)?;
    // Bound data copies for non-executable roles, including the empty PDA.
    for (i,len) in [(ACTOR,0),(FARM,88),(AUTH,0),(MINT_I,82),
        (PRINCIPAL,165),(REWARDS,165),(USER,165),(POS,0)]{
        check(a[i].data_len()==len)?;
    }
    let mut before=capture(a,SnapshotLayout::EmptyPosition)?;
    let (due,remaining,funded)={
        let b:Vec<_>=before.iter().map(Snapshot::view).collect();
        position_creation(e,&b,ix,slot,rent.minimum_balance(81),
            rent.minimum_balance(0)).map_err(invalid)?
    };
    let id_bytes=id.to_le_bytes();let bump_bytes=[pos_bump];
    let seeds:&[&[u8]]=&[b"position-v1",farm.as_ref(),&id_bytes,&bump_bytes];
    let sys=*system.key;
    if due>0{
        let fund=Instruction{program_id:sys,accounts:vec![
            AccountMeta::new(*a[ACTOR].key,true),AccountMeta::new(*a[POS].key,false)],
            data:position_transfer_data(due).to_vec()};
        invoke(&fund,&[a[ACTOR].clone(),a[POS].clone(),system.clone()])?;
    }
    // Allocate and assign rather than CreateAccount, so unsolicited SOL
    // prefunding cannot permanently block the next position nonce.
    let allocate=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*a[POS].key,true)],
        data:position_allocate_data().to_vec()};
    invoke_signed(&allocate,&[a[POS].clone(),system.clone()],&[seeds])?;
    let assign=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*a[POS].key,true)],
        data:position_assign_data().to_vec()};
    invoke_signed(&assign,&[a[POS].clone(),system.clone()],&[seeds])?;
    before[ACTOR].lamports=remaining;
    before[POS].lamports=funded;
    before[POS].owner=program.to_bytes();
    before[POS].data=vec![0;81];
    // Check the complete actual post-creation state before proceeding to
    // the existing token-CPI gate. No reference borrows cross invocations.
    for (p,x) in before.iter().zip(a){matches_snapshot(x,p)?;}
    check(rent.is_exempt(a[POS].lamports(),a[POS].data_len()))?;
    Ok(before)
}
// Initializer is deliberately limited to the hard-coded local fixture,
// with a fixed instruction byte, immutable terms and fixed program/mint.
// Any actor may pay the rent; nobody gains a privileged withdrawal role.
fn initialize_account<'a>(payer:&AccountInfo<'a>,target:&AccountInfo<'a>,
    system:&AccountInfo<'a>,due:u64,size:usize,owner:Key,seeds:&[&[u8]])->ProgramResult{
    check((size==88 && owner==PROGRAM)||(size==165 && owner==TOKEN))?;
    let sys=*system.key;
    if due>0{
        let fund=Instruction{program_id:sys,accounts:vec![
            AccountMeta::new(*payer.key,true),AccountMeta::new(*target.key,false)],
            data:position_transfer_data(due).to_vec()};
        invoke(&fund,&[payer.clone(),target.clone(),system.clone()])?;
    }
    let allocate=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*target.key,true)],
        data:init_allocate_data(size).map_err(invalid)?.to_vec()};
    invoke_signed(&allocate,&[target.clone(),system.clone()],&[seeds])?;
    let assign=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*target.key,true)],
        data:init_assign_data(owner).map_err(invalid)?.to_vec()};
    invoke_signed(&assign,&[target.clone(),system.clone()],&[seeds])?;
    Ok(())
}
fn initialize_farm(program:&Pubkey,a:&[AccountInfo<'_>],ix:&[u8])->ProgramResult{
    check(ix==[3] && a.len()==8)?;
    let token_program=&a[6];let system=&a[7];
    check(token_program.key.to_bytes()==TOKEN && token_program.executable &&
        !token_program.is_signer && !token_program.is_writable)?;
    check(system.key.to_bytes()==SYSTEM && system.executable &&
        !system.is_signer && !system.is_writable)?;
    let mint_key=Pubkey::new_from_array(MINT);
    let id=LOCAL_FARM_ID.to_le_bytes();
    let (farm,fb)=derive(&[b"farm-v1",mint_key.as_ref(),&id],program)?;
    let (authority,_)=derive(&[b"authority-v1",farm.as_ref()],program)?;
    let (principal,pb)=derive(&[b"principal-v1",farm.as_ref()],program)?;
    let (rewards,rb)=derive(&[b"reward-v1",farm.as_ref()],program)?;
    let expected=[a[ACTOR].key.to_bytes(),farm.to_bytes(),authority.to_bytes(),
        MINT,principal.to_bytes(),rewards.to_bytes()];
    validate_actor_curve(a[ACTOR].key)?;
    // Reject malformed data lengths before making any memory copy or CPI.
    for (i,len) in [(ACTOR,0),(FARM,0),(AUTH,0),(MINT_I,82),(PRINCIPAL,0),(REWARDS,0)]{
        check(a[i].data_len()==len)?;
    }
    let slot=read_clock()?.slot;let rent=read_rent()?;
    check(rent.is_exempt(a[MINT_I].lamports(),82))?;
    let mut before=capture(&a[..6],SnapshotLayout::Bootstrap)?;
    let p={
        let views:Vec<_>=before.iter().map(Snapshot::view).collect();
        initialization_plan(&expected,&views,slot,
            [rent.minimum_balance(88),rent.minimum_balance(165),rent.minimum_balance(165)],
            rent.minimum_balance(0)).map_err(invalid)?
    };
    let fb_bytes=[fb];let pb_bytes=[pb];let rb_bytes=[rb];
    let farm_seeds:&[&[u8]]=&[b"farm-v1",mint_key.as_ref(),&id,&fb_bytes];
    let principal_seeds:&[&[u8]]=&[b"principal-v1",farm.as_ref(),&pb_bytes];
    let reward_seeds:&[&[u8]]=&[b"reward-v1",farm.as_ref(),&rb_bytes];
    initialize_account(&a[ACTOR],&a[FARM],system,p.due[0],88,PROGRAM,farm_seeds)?;
    initialize_account(&a[ACTOR],&a[PRINCIPAL],system,p.due[1],165,TOKEN,principal_seeds)?;
    initialize_account(&a[ACTOR],&a[REWARDS],system,p.due[2],165,TOKEN,reward_seeds)?;
    for i in [PRINCIPAL,REWARDS]{
        let init=Instruction{program_id:*token_program.key,accounts:vec![
            AccountMeta::new(*a[i].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false)],
            data:vault_initialize_data(authority.to_bytes()).to_vec()};
        invoke(&init,&[a[i].clone(),a[MINT_I].clone(),token_program.clone()])?;
    }
    // Predict every changed byte, owner and lamport, with zero liabilities.
    // No borrows into AccountInfo cross a CPI. Any mismatch fails the whole
    // transaction before the immutable farm configuration is written.
    before[ACTOR].lamports=p.remaining;
    for (j,&i) in INIT_TARGETS.iter().enumerate(){
        before[i].lamports=p.funded[j];
        before[i].owner=if i==FARM{PROGRAM}else{TOKEN};
        before[i].data=if i==FARM{vec![0;88]}else{
            initialized_vault_bytes(authority.to_bytes()).to_vec()};
        check(rent.is_exempt(a[i].lamports(),INIT_SIZES[j]))?;
    }
    for (x,want) in a[..6].iter().zip(before.iter()){matches_snapshot(x,want)?;}
    let encoded=p.farm.encode();
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&encoded);
    Ok(())
}
fn process_instruction(program:&Pubkey,all:&[AccountInfo<'_>],ix:&[u8])->ProgramResult{
    check(program.to_bytes()==PROGRAM)?;
    if ix.first()==Some(&3){return initialize_farm(program,all,ix);}
    let action=decode_instruction(ix).map_err(invalid)?;
    let creating=all.len()==10 && matches!(&action,Action::Deposit(..));
    let nonce=match action{Action::Fund(_)=>None,Action::Deposit(id,_)|Action::Exit(id)=>Some(id)};
    check(creating || all.len()==if nonce.is_some(){9}else{8})?;
    let a=if creating{&all[..9]}else{all};
    // Only the program-owned, fixed-layout farm can supply its immutable ID.
    check(a[FARM].owner==program && a[FARM].data_len()==88)?;
    let f=Farm::decode(&a[FARM].try_borrow_data()?).map_err(invalid)?;
    let mint=Pubkey::new_from_array(MINT);
    let token=Pubkey::new_from_array(TOKEN);
    let (farm,_)=derive(&[b"farm-v1",mint.as_ref(),&f.id.to_le_bytes()],program)?;
    let (authority,bump)=derive(&[b"authority-v1",farm.as_ref()],program)?;
    let (principal,_)=derive(&[b"principal-v1",farm.as_ref()],program)?;
    let (rewards,_)=derive(&[b"reward-v1",farm.as_ref()],program)?;
    let (user,_)=derive(&[a[ACTOR].key.as_ref(),token.as_ref(),mint.as_ref()],&ATA)?;
    let position_derived=match nonce{
        None=>None,
        Some(id)=>Some(derive(&[b"position-v1",farm.as_ref(),&id.to_le_bytes()],program)?),
    };
    let position=position_derived.as_ref().map(|(key,_)|key.to_bytes());
    validate_actor_curve(a[ACTOR].key)?;
    let e=Expected{farm_id:f.id,actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),
        authority:authority.to_bytes(),principal:principal.to_bytes(),rewards:rewards.to_bytes(),
        user:user.to_bytes(),position};
    let slot=read_clock()?.slot;
    let rent=read_rent()?;
    for i in [FARM,MINT_I,PRINCIPAL,REWARDS,USER]{
        check(rent.is_exempt(a[i].lamports(),a[i].data_len()))?;
    }
    if nonce.is_some() && !creating{check(rent.is_exempt(a[POS].lamports(),a[POS].data_len()))?;}
    // For creation, the complete projected input is checked before any
    // system CPI, then the actual result is checked against that projection.
    let before=if creating{
        create_position(program,all,&e,ix,slot,&rent,&farm,
            nonce.ok_or(ProgramError::InvalidArgument)?,
            position_derived.ok_or(ProgramError::InvalidSeeds)?.1)?
    }else{capture(a,SnapshotLayout::Ordinary)?};
    let b:Vec<_>=before.iter().map(Snapshot::view).collect();
    let planned=prepare(&e,&b,ix,slot).map_err(invalid)?;
    let bump_bytes=[bump];
    let signer_seeds:&[&[u8]]=&[b"authority-v1",farm.as_ref(),&bump_bytes];
    for &(from,to,amount) in &planned.transfers{
        let src=PRINCIPAL+role(from).map_err(invalid)?;
        let dst=PRINCIPAL+role(to).map_err(invalid)?;
        let signer=if src==USER{ACTOR}else{AUTH};
        // Legacy SPL TransferChecked = tag 12, amount u64 LE, decimals 0.
        // No other instruction kind or target program is permitted.
        let mut data=vec![12];data.extend_from_slice(&amount.to_le_bytes());data.push(0);
        let leg=Instruction{program_id:token,accounts:vec![
            AccountMeta::new(*a[src].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false),
            AccountMeta::new(*a[dst].key,false),AccountMeta::new_readonly(*a[signer].key,true)],data};
        let infos=[a[src].clone(),a[MINT_I].clone(),a[dst].clone(),a[signer].clone(),a[TOKEN_I].clone()];
        if signer==ACTOR{invoke(&leg,&infos)?;}else{invoke_signed(&leg,&infos,&[signer_seeds])?;}
    }
    // No borrows into AccountInfo cross a CPI. On error the runtime must
    // roll back all legs; no host-side comparison substitutes for that test.
    let after=capture(a,SnapshotLayout::Ordinary)?;
    // The projected empty data slice is used only for the read-only
    // executable role. Its actual length/hash must match separately;
    // verify_post still checks every other byte and all role metadata.
    check(before.len()==after.len())?;
    for (p,q) in before.iter().zip(after.iter()){
        check(p.executable_identity==q.executable_identity)?;
    }
    let c:Vec<_>=after.iter().map(Snapshot::view).collect();
    let verified=verify_post(&e,&b,&c,ix,slot).map_err(invalid)?;
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&verified.farm.encode());
    if let Some(p)=verified.position{
        a[POS].try_borrow_mut_data()?.copy_from_slice(&p.encode());
    }
    Ok(())
}
