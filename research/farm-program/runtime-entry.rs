// Local genesis-fixture adapter candidate only. No account creation,
// initialization, arbitrary CPI or production configuration instructions.
// Build is intentionally gated on a separately reviewed SDK lock and SBF toolchain.
use super::*;
use solana_program::{
    account_info::AccountInfo, clock::Clock, entrypoint::ProgramResult,
    instruction::{AccountMeta,Instruction}, program::{invoke,invoke_signed},
    program_error::ProgramError, pubkey::Pubkey, rent::Rent, sysvar::Sysvar,
};
solana_program::entrypoint!(process_instruction);

const ATA: Pubkey = solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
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
    check(a[ACTOR].key.is_on_curve())?;
    let e=Expected{farm_id:f.id,actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),
        authority:authority.to_bytes(),principal:principal.to_bytes(),rewards:rewards.to_bytes(),
        user:user.to_bytes(),position};
    let slot=Clock::get()?.slot;
    let rent=Rent::get()?;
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
