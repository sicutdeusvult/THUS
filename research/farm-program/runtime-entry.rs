// Local genesis-fixture adapter candidate only. No account creation,
// initialization, arbitrary CPI or production configuration instructions.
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
        sol_curve_validate_point,sol_get_clock_sysvar,sol_get_rent_sysvar,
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
}
impl Snapshot {
    fn view(&self)->Account<'_>{
        Account{key:self.key,owner:self.owner,lamports:self.lamports,
            signer:self.signer,writable:self.writable,executable:self.executable,data:&self.data}
    }
}
fn capture(a:&[AccountInfo<'_>])->Result<Vec<Snapshot>,ProgramError>{
    a.iter().map(|x|Ok(Snapshot{key:x.key.to_bytes(),owner:x.owner.to_bytes(),
        lamports:**x.try_borrow_lamports()?,signer:x.is_signer,writable:x.is_writable,
        executable:x.executable,data:x.try_borrow_data()?.to_vec()})).collect()
}
fn process_instruction(program:&Pubkey,a:&[AccountInfo<'_>],ix:&[u8])->ProgramResult{
    check(program.to_bytes()==PROGRAM)?;
    let action=decode_instruction(ix).map_err(invalid)?;
    let nonce=match action{Action::Fund(_)=>None,Action::Deposit(id,_)|Action::Exit(id)=>Some(id)};
    check(a.len()==if nonce.is_some(){9}else{8})?;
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
    let position=match nonce{
        None=>None,
        Some(id)=>Some(derive(&[b"position-v1",farm.as_ref(),&id.to_le_bytes()],program)?.0.to_bytes()),
    };
    validate_actor_curve(a[ACTOR].key)?;
    let e=Expected{farm_id:f.id,actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),
        authority:authority.to_bytes(),principal:principal.to_bytes(),rewards:rewards.to_bytes(),
        user:user.to_bytes(),position};
    let slot=read_clock()?.slot;
    let rent=read_rent()?;
    for i in [FARM,MINT_I,PRINCIPAL,REWARDS,USER]{
        check(rent.is_exempt(a[i].lamports(),a[i].data_len()))?;
    }
    if nonce.is_some(){check(rent.is_exempt(a[POS].lamports(),a[POS].data_len()))?;}
    // Validate the entire input before any invocation. In particular,
    // a deposit position is already allocated by the synthetic genesis bank.
    let before=capture(a)?;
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
    let after=capture(a)?;
    let c:Vec<_>=after.iter().map(Snapshot::view).collect();
    let verified=verify_post(&e,&b,&c,ix,slot).map_err(invalid)?;
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&verified.farm.encode());
    if let Some(p)=verified.position{
        a[POS].try_borrow_mut_data()?.copy_from_slice(&p.encode());
    }
    Ok(())
}
