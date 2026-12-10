// Local synthetic V2 lifecycle adapter. Only fixed System/SPL instructions.
// The full 60M reserve is transferred in the same transaction that creates
// the vaults and ledger. No partially activated state or admin authority.
fn capture_lifecycle(a:&[AccountInfo<'_>],keys:&[Key],lengths:&[usize],code_roles:&[usize])->Result<Vec<Snapshot>,ProgramError>{
    check(a.len()==keys.len()&&a.len()==lengths.len())?;
    for(i,x)in a.iter().enumerate(){
        let code=code_roles.contains(&i);
        check(x.key.to_bytes()==keys[i]&&keys[i]!=PROGRAM&&!keys[..i].contains(&keys[i]))?;
        check(x.executable==code&&x.is_signer==(i==0))?;
        if code{check(!x.is_writable&&x.data_len()<=MAX_EXECUTABLE)?;}
        else{check(x.data_len()==lengths[i])?;}
    }
    a.iter().enumerate().map(|(i,x)|{
        let d=x.try_borrow_data()?;
        let (data,code)=if code_roles.contains(&i){(Vec::new(),Some((d.len(),hash(&d)?)))}
            else{(d.to_vec(),None)};
        Ok(Snapshot{key:x.key.to_bytes(),owner:x.owner.to_bytes(),lamports:**x.try_borrow_lamports()?,
            signer:x.is_signer,writable:x.is_writable,executable:x.executable,data,code})
    }).collect()
}
fn matches_lifecycle(a:&[AccountInfo<'_>],want:&[Snapshot])->ProgramResult{
    check(a.len()==want.len())?;
    for(x,p)in a.iter().zip(want){
        check(x.key.to_bytes()==p.key&&x.owner.to_bytes()==p.owner&&x.lamports()==p.lamports&&
            x.is_signer==p.signer&&x.is_writable==p.writable&&x.executable==p.executable)?;
        let d=x.try_borrow_data()?;
        if let Some((len,digest))=p.code{
            check(x.executable&&!x.is_signer&&!x.is_writable&&d.len()==len)?;
            check(hash(&d)?==digest)?;
        }else{check(&**d==p.data.as_slice())?;}
    }
    Ok(())
}
fn allocate_account<'a>(payer:&AccountInfo<'a>,target:&AccountInfo<'a>,system:&AccountInfo<'a>,
    due:u64,size:usize,owner:Key,seeds:&[&[u8]])->ProgramResult{
    check(system.key.to_bytes()==SYSTEM&&system.executable&&!system.is_signer&&!system.is_writable)?;
    check((matches!(size,FARM_LEN|WALLET_LEN)&&owner==PROGRAM)||(size==165&&owner==TOKEN))?;
    let sys=*system.key;
    if due>0{
        let fund=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*payer.key,true),
            AccountMeta::new(*target.key,false)],data:system_transfer(due).to_vec()};
        invoke(&fund,&[payer.clone(),target.clone(),system.clone()])?;
    }
    // Allocate and assign separately; unsolicited lamports to an empty
    // canonical PDA do not prevent initialization or wallet creation.
    let allocate=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*target.key,true)],
        data:system_allocate(size).map_err(invalid)?.to_vec()};
    invoke_signed(&allocate,&[target.clone(),system.clone()],&[seeds])?;
    let assign=Instruction{program_id:sys,accounts:vec![AccountMeta::new(*target.key,true)],
        data:system_assign(owner).map_err(invalid)?.to_vec()};
    invoke_signed(&assign,&[target.clone(),system.clone()],&[seeds])?;
    Ok(())
}
fn bootstrap(program:&Pubkey,a:&[AccountInfo<'_>])->ProgramResult{
    check(a.len()==9)?;
    let mint_key=Pubkey::new_from_array(MINT);let token_key=Pubkey::new_from_array(TOKEN);
    let (farm,fb)=derive(&[b"farm-v2",mint_key.as_ref()],program)?;
    let (authority,_)=derive(&[b"authority-v2",farm.as_ref()],program)?;
    let (principal,pb)=derive(&[b"principal-v2",farm.as_ref()],program)?;
    let (rewards,rb)=derive(&[b"reward-v2",farm.as_ref()],program)?;
    let (user,_)=derive(&[a[ACTOR].key.as_ref(),token_key.as_ref(),mint_key.as_ref()],&ATA)?;
    curve(a[ACTOR].key)?;
    let e=Expected{actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),authority:authority.to_bytes(),
        principal:principal.to_bytes(),rewards:rewards.to_bytes(),user:user.to_bytes(),wallet:SYSTEM};
    let unix=unix_time()?;let r=rent()?;
    let minima:MinRent=[r.minimum_balance(0),r.minimum_balance(FARM_LEN),0,r.minimum_balance(82),
        r.minimum_balance(165),r.minimum_balance(165),r.minimum_balance(165),0,0];
    let mut before=capture_lifecycle(a,&bootstrap_keys(&e),&[0,0,0,82,0,0,165,0,0],&[TOKEN_I,WALLET])?;
    let p={let views:Vec<_>=before.iter().map(Snapshot::view).collect();
        bootstrap_plan(&e,&views,unix,&minima).map_err(invalid)?};
    let system=&a[WALLET];let token_program=&a[TOKEN_I];
    let fb_bytes=[fb];let pb_bytes=[pb];let rb_bytes=[rb];
    let farm_seeds:&[&[u8]]=&[b"farm-v2",mint_key.as_ref(),&fb_bytes];
    let principal_seeds:&[&[u8]]=&[b"principal-v2",farm.as_ref(),&pb_bytes];
    let rewards_seeds:&[&[u8]]=&[b"reward-v2",farm.as_ref(),&rb_bytes];
    allocate_account(&a[ACTOR],&a[FARM],system,p.due[0],FARM_LEN,PROGRAM,farm_seeds)?;
    allocate_account(&a[ACTOR],&a[PRINCIPAL],system,p.due[1],165,TOKEN,principal_seeds)?;
    allocate_account(&a[ACTOR],&a[REWARDS],system,p.due[2],165,TOKEN,rewards_seeds)?;
    for i in [PRINCIPAL,REWARDS]{
        let init=Instruction{program_id:token_key,accounts:vec![
            AccountMeta::new(*a[i].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false)],
            data:vault_init_wire(authority.to_bytes()).to_vec()};
        invoke(&init,&[a[i].clone(),a[MINT_I].clone(),token_program.clone()])?;
    }
    before[ACTOR].lamports=p.remaining;
    for(j,&i)in BOOTSTRAP_TARGETS.iter().enumerate(){
        before[i].lamports=p.funded[j];
        before[i].owner=if i==FARM{PROGRAM}else{TOKEN};
        before[i].data=if i==FARM{vec![0;FARM_LEN]}else{vault_bytes(authority.to_bytes(),0).to_vec()};
        check(r.is_exempt(a[i].lamports(),BOOTSTRAP_SIZES[j]))?;
    }
    // Every initialized byte, balance and owner must match before funding.
    matches_lifecycle(a,&before)?;
    let leg=Leg{from:USER,to:REWARDS,signer:ACTOR,amount:BUDGET};
    let fund=Instruction{program_id:token_key,accounts:vec![
        AccountMeta::new(*a[USER].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false),
        AccountMeta::new(*a[REWARDS].key,false),AccountMeta::new_readonly(*a[ACTOR].key,true)],
        data:leg.wire().to_vec()};
    invoke(&fund,&[a[USER].clone(),a[MINT_I].clone(),a[REWARDS].clone(),a[ACTOR].clone(),token_program.clone()])?;
    put(&mut before[USER].data,64,p.user_after);
    put(&mut before[REWARDS].data,64,BUDGET);
    // Exact funding, not just a nominal ledger credit. Any error must
    // roll back all account allocations and token transfers in this call.
    matches_lifecycle(a,&before)?;
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&p.farm.encode());
    Ok(())
}
fn create_wallet(program:&Pubkey,a:&[AccountInfo<'_>])->ProgramResult{
    check(a.len()==4)?;
    let mint=Pubkey::new_from_array(MINT);
    let (farm,_)=derive(&[b"farm-v2",mint.as_ref()],program)?;
    let (wallet,wb)=derive(&[b"wallet-v2",farm.as_ref(),a[0].key.as_ref()],program)?;
    curve(a[0].key)?;
    let e=Expected{actor:a[0].key.to_bytes(),farm:farm.to_bytes(),wallet:wallet.to_bytes(),
        authority:SYSTEM,principal:SYSTEM,rewards:SYSTEM,user:SYSTEM};
    let unix=unix_time()?;let r=rent()?;
    let minimum=[r.minimum_balance(0),r.minimum_balance(FARM_LEN),r.minimum_balance(WALLET_LEN)];
    let mut before=capture_lifecycle(a,&wallet_creation_keys(&e),&[0,FARM_LEN,0,0],&[3])?;
    let p={let views:Vec<_>=before.iter().map(Snapshot::view).collect();
        wallet_creation_plan(&e,&views,unix,minimum).map_err(invalid)?};
    let wb_bytes=[wb];let seeds:&[&[u8]]=&[b"wallet-v2",farm.as_ref(),a[0].key.as_ref(),&wb_bytes];
    allocate_account(&a[0],&a[2],&a[3],p.due,WALLET_LEN,PROGRAM,seeds)?;
    before[0].lamports=p.remaining;
    before[2].lamports=p.funded;before[2].owner=PROGRAM;before[2].data=vec![0;WALLET_LEN];
    matches_lifecycle(a,&before)?;
    check(r.is_exempt(a[2].lamports(),WALLET_LEN))?;
    Ok(())
}
