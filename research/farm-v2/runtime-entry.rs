// Local-only ordinary V2 SBF adapter over preallocated funded fixtures.
// Reuse the native boundary's prepare/verify_post and fixed instruction ABI.
// No initialization, funding, closure, migration or production identity.
use super::*;
use {
    solana_account_info::AccountInfo, solana_clock::Clock,
    solana_cpi::{invoke,invoke_signed},
    solana_instruction::{AccountMeta,Instruction},
    solana_program_error::{ProgramError,ProgramResult},
    solana_pubkey::Pubkey, solana_rent::Rent,
    solana_define_syscall::definitions::{sol_curve_validate_point,sol_get_clock_sysvar,sol_get_rent_sysvar,sol_sha256},
};
solana_program_entrypoint::entrypoint!(process_instruction);

const ATA:Pubkey=Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
fn invalid(_:())->ProgramError{ProgramError::InvalidArgument}
fn check(b:bool)->ProgramResult{need(b).map_err(invalid)}
fn derive(seeds:&[&[u8]],program:&Pubkey)->Result<(Pubkey,u8),ProgramError>{
    Pubkey::try_find_program_address(seeds,program).ok_or(ProgramError::InvalidSeeds)
}
fn unix_time()->Result<i64,ProgramError>{
    let mut c=Clock::default();
    let status=unsafe{sol_get_clock_sysvar((&mut c as *mut Clock).cast())};
    if status==0{Ok(c.unix_timestamp)}else{Err(ProgramError::from(status))}
}
fn rent()->Result<Rent,ProgramError>{
    let mut r=Rent::default();
    let status=unsafe{sol_get_rent_sysvar((&mut r as *mut Rent).cast())};
    if status==0{Ok(r)}else{Err(ProgramError::from(status))}
}
fn curve(key:&Pubkey)->ProgramResult{
    let b=key.to_bytes();let mut scratch=0u8;
    check(unsafe{sol_curve_validate_point(0,b.as_ptr(),&mut scratch)}==0)
}
fn hash(data:&[u8])->Result<Key,ProgramError>{
    let values=[data];let mut digest=[0;32];
    let status=unsafe{sol_sha256(values.as_ptr().cast(),1,digest.as_mut_ptr())};
    if status==0{Ok(digest)}else{Err(ProgramError::from(status))}
}
struct Snapshot{
    key:Key,owner:Key,lamports:u64,signer:bool,writable:bool,executable:bool,
    data:Vec<u8>,code:Option<(usize,Key)>,
}
impl Snapshot{
    fn view(&self)->Account<'_>{Account{key:self.key,owner:self.owner,lamports:self.lamports,
        signer:self.signer,writable:self.writable,executable:self.executable,data:&self.data}}
}
fn capture(a:&[AccountInfo<'_>],e:&Expected)->Result<Vec<Snapshot>,ProgramError>{
    check(a.len()==9)?;
    let keys=e.keys();
    let lengths=[0,FARM_LEN,0,82,165,165,165,0,WALLET_LEN];
    // Check actual lengths and canonical read-only token identity before
    // allocations; the native boundary repeats role/owner/rent checks.
    for (i,x) in a.iter().enumerate(){
        check(x.key.to_bytes()==keys[i]&&keys[i]!=PROGRAM&&keys[i]!=SYSTEM&&
            !keys[..i].contains(&keys[i]))?;
        check(x.is_signer==(i==ACTOR)&&x.executable==(i==TOKEN_I))?;
        if i!=ACTOR{check(x.is_writable==matches!(i,FARM|PRINCIPAL|REWARDS|USER|WALLET))?;}
        if i==TOKEN_I{check(x.data_len()<=MAX_EXECUTABLE)?;}
        else{check(x.data_len()==lengths[i])?;}
    }
    a.iter().enumerate().map(|(i,x)|{
        let d=x.try_borrow_data()?;
        let (data,code)=if i==TOKEN_I{(Vec::new(),Some((d.len(),hash(&d)?)))}
            else{(d.to_vec(),None)};
        Ok(Snapshot{key:x.key.to_bytes(),owner:x.owner.to_bytes(),lamports:**x.try_borrow_lamports()?,
            signer:x.is_signer,writable:x.is_writable,executable:x.executable,data,code})
    }).collect()
}
fn process_instruction(program:&Pubkey,a:&[AccountInfo<'_>],ix:&[u8])->ProgramResult{
    check(program.to_bytes()==PROGRAM)?;
    if ix==[0]{return bootstrap(program,a);}
    if ix==[5]{return create_wallet(program,a);}
    if ix==[6]{return recover_unused(program,a);}
    check(a.len()==9)?;
    decode_action(ix).map_err(invalid)?;
    let mint=Pubkey::new_from_array(MINT);let token_key=Pubkey::new_from_array(TOKEN);
    let (farm,_)=derive(&[b"farm-v2",mint.as_ref()],program)?;
    let (authority,bump)=derive(&[b"authority-v2",farm.as_ref()],program)?;
    let (principal,_)=derive(&[b"principal-v2",farm.as_ref()],program)?;
    let (rewards,_)=derive(&[b"reward-v2",farm.as_ref()],program)?;
    let (user,_)=derive(&[a[ACTOR].key.as_ref(),token_key.as_ref(),mint.as_ref()],&ATA)?;
    let (wallet,_)=derive(&[b"wallet-v2",farm.as_ref(),a[ACTOR].key.as_ref()],program)?;
    curve(a[ACTOR].key)?;
    let e=Expected{actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),authority:authority.to_bytes(),
        principal:principal.to_bytes(),rewards:rewards.to_bytes(),user:user.to_bytes(),wallet:wallet.to_bytes()};
    let unix=unix_time()?;let r=rent()?;
    let minima:MinRent=[0,r.minimum_balance(FARM_LEN),0,r.minimum_balance(82),
        r.minimum_balance(165),r.minimum_balance(165),r.minimum_balance(165),0,r.minimum_balance(WALLET_LEN)];
    let before=capture(a,&e)?;
    let b:Vec<_>=before.iter().map(Snapshot::view).collect();
    let p=prepare(&e,&b,ix,unix,&minima).map_err(invalid)?;
    let bump_bytes=[bump];let seeds:&[&[u8]]=&[b"authority-v2",farm.as_ref(),&bump_bytes];
    for leg in &p.legs{
        // Leg identities, order, amount and wire are provided only by
        // the native boundary. No user-supplied CPI target or payload.
        let (from,to,signer)=(leg.from,leg.to,leg.signer);
        let instruction=Instruction{program_id:token_key,accounts:vec![
            AccountMeta::new(*a[from].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false),
            AccountMeta::new(*a[to].key,false),AccountMeta::new_readonly(*a[signer].key,true)],data:leg.wire().to_vec()};
        let infos=[a[from].clone(),a[MINT_I].clone(),a[to].clone(),a[signer].clone(),a[TOKEN_I].clone()];
        if signer==ACTOR{invoke(&instruction,&infos)?;}else{
            check(signer==AUTH)?;invoke_signed(&instruction,&infos,&[seeds])?;
        }
    }
    let after=capture(a,&e)?;
    // Token executable projection is empty only because actual borrowed
    // code length and SHA-256 are checked independently at both snapshots.
    check(before.len()==after.len())?;
    for (x,y) in before.iter().zip(after.iter()){check(x.code==y.code)?;}
    let c:Vec<_>=after.iter().map(Snapshot::view).collect();
    let verified=verify_post(&e,&b,&c,ix,unix,&minima).map_err(invalid)?;
    check(verified==p)?;
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&verified.plan.farm.encode());
    a[WALLET].try_borrow_mut_data()?.copy_from_slice(&verified.plan.wallet.encode());
    Ok(())
}

include!("runtime-lifecycle.rs");
include!("runtime-terminal.rs");
