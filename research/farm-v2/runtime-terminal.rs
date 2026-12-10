// Terminal-only adapter. No caller-supplied amount, destination or seeds.
fn recover_unused(program:&Pubkey,a:&[AccountInfo<'_>])->ProgramResult{
    check(a.len()==TERMINAL_LEN)?;
    let mint_key=Pubkey::new_from_array(MINT);let token_key=Pubkey::new_from_array(TOKEN);
    let treasury=Pubkey::new_from_array(TREASURY);
    let(farm,_)=derive(&[b"farm-v2",mint_key.as_ref()],program)?;
    let(authority,bump)=derive(&[b"authority-v2",farm.as_ref()],program)?;
    let(principal,_)=derive(&[b"principal-v2",farm.as_ref()],program)?;
    let(rewards,_)=derive(&[b"reward-v2",farm.as_ref()],program)?;
    let(recipient,_)=derive(&[treasury.as_ref(),token_key.as_ref(),mint_key.as_ref()],&ATA)?;
    curve(a[ACTOR].key)?;curve(&treasury)?;
    let e=TerminalExpected{actor:a[ACTOR].key.to_bytes(),farm:farm.to_bytes(),authority:authority.to_bytes(),
        principal:principal.to_bytes(),rewards:rewards.to_bytes(),recipient:recipient.to_bytes()};
    let unix=unix_time()?;let r=rent()?;
    let minima:MinRent=[0,r.minimum_balance(FARM_LEN),0,r.minimum_balance(82),
        r.minimum_balance(165),r.minimum_balance(165),r.minimum_balance(165),0,0];
    let mut before=capture_lifecycle(a,&e.keys(),&[0,FARM_LEN,0,82,165,165,165,0],&[TOKEN_I])?;
    let p={let views:Vec<_>=before.iter().map(Snapshot::view).collect();
        terminal_plan(&e,&views,unix,&minima).map_err(invalid)?};
    let bump_bytes=[bump];let seeds:&[&[u8]]=&[b"authority-v2",farm.as_ref(),&bump_bytes];
    let ix=Instruction{program_id:token_key,accounts:vec![
        AccountMeta::new(*a[REWARDS].key,false),AccountMeta::new_readonly(*a[MINT_I].key,false),
        AccountMeta::new(*a[USER].key,false),AccountMeta::new_readonly(*a[AUTH].key,true)],
        data:p.leg.wire().to_vec()};
    invoke_signed(&ix,&[a[REWARDS].clone(),a[MINT_I].clone(),a[USER].clone(),a[AUTH].clone(),a[TOKEN_I].clone()],&[seeds])?;
    put(&mut before[REWARDS].data,64,p.reward_after);
    put(&mut before[USER].data,64,p.recipient_after);
    // Compare every account and metadata (including immutable principal
    // vault and executable hash) before the terminal marker is written.
    matches_lifecycle(a,&before)?;
    a[FARM].try_borrow_mut_data()?.copy_from_slice(&p.closed.encode());
    Ok(())
}
