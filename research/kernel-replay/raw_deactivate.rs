//! THUS-only raw Deactivate harness, added as an untracked Cargo binary
//! to the pinned upstream workspace. No wallet, signer secrets or RPC.
//! Uses Mollusk's instruction API, not transaction admission or a validator.
use {
    mollusk_svm::{program::loader_keys::LOADER_V3, result::ProgramResult, Mollusk},
    serde_json::{json, Value},
    solana_account::Account,
    solana_clock::Clock,
    solana_instruction::{AccountMeta, Instruction},
    solana_pubkey::Pubkey,
    solana_rent::Rent,
    solana_sdk_ids::{stake::ID as STAKE_ID, system_program},
    std::{fs, path::Path},
};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn meta(key: &Pubkey, a: &Account) -> Value {
    json!({"keyHex":hex(key.as_ref()), "ownerHex":hex(a.owner.as_ref()),
        "lamports":a.lamports.to_string(), "executable":a.executable,
        "rentEpoch":a.rent_epoch.to_string(), "dataBytes":a.data.len()})
}

fn setup_features(m: &mut Mollusk, profile: &Value) -> Value {
    let flags = profile["flags"].as_object().expect("feature flag object");
    assert_eq!(flags.len(), 51);
    let flag = |name: &str| flags[name].as_bool().expect("feature flag boolean");
    let mut f = *m.feature_set();
    f.move_precompile_verification_to_svm = flag("move_precompile_verification_to_svm");
    f.virtual_address_space_adjustments = flag("virtual_address_space_adjustments");
    f.account_data_direct_mapping = flag("account_data_direct_mapping");
    f.enable_bpf_loader_set_authority_checked_ix = flag("enable_bpf_loader_set_authority_checked_ix");
    f.deplete_cu_meter_on_vm_failure = flag("deplete_cu_meter_on_vm_failure");
    f.abort_on_invalid_curve = flag("abort_on_invalid_curve");
    f.blake3_syscall_enabled = flag("blake3_syscall_enabled");
    f.curve25519_syscall_enabled = flag("curve25519_syscall_enabled");
    f.disable_fees_sysvar = flag("disable_fees_sysvar");
    f.disable_sbpf_v0_execution = flag("disable_sbpf_v0_execution");
    f.disable_sbpf_v0_v1_v2_deployment = flag("disable_sbpf_v0_v1_v2_deployment");
    f.enable_alt_bn128_compression_syscall = flag("enable_alt_bn128_compression_syscall");
    f.enable_alt_bn128_syscall = flag("enable_alt_bn128_syscall");
    f.enable_big_mod_exp_syscall = flag("enable_big_mod_exp_syscall");
    f.enable_get_epoch_stake_syscall = flag("enable_get_epoch_stake_syscall");
    f.enable_poseidon_syscall = flag("enable_poseidon_syscall");
    f.get_sysvar_syscall_enabled = flag("get_sysvar_syscall_enabled");
    f.last_restart_slot_sysvar = flag("last_restart_slot_sysvar");
    f.reenable_sbpf_v0_execution = flag("reenable_sbpf_v0_execution");
    f.remaining_compute_units_syscall_enabled = flag("remaining_compute_units_syscall_enabled");
    f.remove_bpf_loader_incorrect_program_id = flag("remove_bpf_loader_incorrect_program_id");
    f.move_stake_and_move_lamports_ixs = flag("move_stake_and_move_lamports_ixs");
    f.deprecate_legacy_vote_ixs = flag("deprecate_legacy_vote_ixs");
    f.simplify_alt_bn128_syscall_error_codes = flag("simplify_alt_bn128_syscall_error_codes");
    f.fix_alt_bn128_multiplication_input_length = flag("fix_alt_bn128_multiplication_input_length");
    f.increase_tx_account_lock_limit = flag("increase_tx_account_lock_limit");
    f.formalize_loaded_transaction_data_size = flag("formalize_loaded_transaction_data_size");
    f.disable_zk_elgamal_proof_program = flag("disable_zk_elgamal_proof_program");
    f.reenable_zk_elgamal_proof_program = flag("reenable_zk_elgamal_proof_program");
    f.delay_commission_updates = flag("delay_commission_updates");
    f.raise_cpi_nesting_limit_to_8 = flag("raise_cpi_nesting_limit_to_8");
    f.increase_cpi_account_info_limit = flag("increase_cpi_account_info_limit");
    f.poseidon_enforce_padding = flag("poseidon_enforce_padding");
    f.fix_alt_bn128_pairing_length_check = flag("fix_alt_bn128_pairing_length_check");
    f.alt_bn128_little_endian = flag("alt_bn128_little_endian");
    f.create_account_allow_prefund = flag("create_account_allow_prefund");
    f.bls_pubkey_management_in_vote_account = flag("bls_pubkey_management_in_vote_account");
    f.enable_alt_bn128_g2_syscalls = flag("enable_alt_bn128_g2_syscalls");
    f.commission_rate_in_basis_points = flag("commission_rate_in_basis_points");
    f.custom_commission_collector = flag("custom_commission_collector");
    f.enable_bls12_381_syscall = flag("enable_bls12_381_syscall");
    f.block_revenue_sharing = flag("block_revenue_sharing");
    f.vote_account_initialize_v2 = flag("vote_account_initialize_v2");
    f.direct_account_pointers_in_program_input = flag("direct_account_pointers_in_program_input");
    f.loader_v3_minimum_extend_program_size = flag("loader_v3_minimum_extend_program_size");
    f.enable_sha512_syscall = flag("enable_sha512_syscall");
    f.relax_post_exec_min_balance_check = flag("relax_post_exec_min_balance_check");
    f.define_ltds_fee_only_semantics = flag("define_ltds_fee_only_semantics");
    f.relax_fee_payer_constraint = flag("relax_fee_payer_constraint");
    f.loader_v3_set_program_data_to_elf_length = flag("loader_v3_set_program_data_to_elf_length");
    f.loaderv3_programdata_size_floor = flag("loaderv3_programdata_size_floor");
    m.set_feature_set(f);
    let actual = m.feature_set();
    let observed = json!({
        "move_precompile_verification_to_svm": actual.move_precompile_verification_to_svm,
        "virtual_address_space_adjustments": actual.virtual_address_space_adjustments,
        "account_data_direct_mapping": actual.account_data_direct_mapping,
        "enable_bpf_loader_set_authority_checked_ix": actual.enable_bpf_loader_set_authority_checked_ix,
        "deplete_cu_meter_on_vm_failure": actual.deplete_cu_meter_on_vm_failure,
        "abort_on_invalid_curve": actual.abort_on_invalid_curve,
        "blake3_syscall_enabled": actual.blake3_syscall_enabled,
        "curve25519_syscall_enabled": actual.curve25519_syscall_enabled,
        "disable_fees_sysvar": actual.disable_fees_sysvar,
        "disable_sbpf_v0_execution": actual.disable_sbpf_v0_execution,
        "disable_sbpf_v0_v1_v2_deployment": actual.disable_sbpf_v0_v1_v2_deployment,
        "enable_alt_bn128_compression_syscall": actual.enable_alt_bn128_compression_syscall,
        "enable_alt_bn128_syscall": actual.enable_alt_bn128_syscall,
        "enable_big_mod_exp_syscall": actual.enable_big_mod_exp_syscall,
        "enable_get_epoch_stake_syscall": actual.enable_get_epoch_stake_syscall,
        "enable_poseidon_syscall": actual.enable_poseidon_syscall,
        "get_sysvar_syscall_enabled": actual.get_sysvar_syscall_enabled,
        "last_restart_slot_sysvar": actual.last_restart_slot_sysvar,
        "reenable_sbpf_v0_execution": actual.reenable_sbpf_v0_execution,
        "remaining_compute_units_syscall_enabled": actual.remaining_compute_units_syscall_enabled,
        "remove_bpf_loader_incorrect_program_id": actual.remove_bpf_loader_incorrect_program_id,
        "move_stake_and_move_lamports_ixs": actual.move_stake_and_move_lamports_ixs,
        "deprecate_legacy_vote_ixs": actual.deprecate_legacy_vote_ixs,
        "simplify_alt_bn128_syscall_error_codes": actual.simplify_alt_bn128_syscall_error_codes,
        "fix_alt_bn128_multiplication_input_length": actual.fix_alt_bn128_multiplication_input_length,
        "increase_tx_account_lock_limit": actual.increase_tx_account_lock_limit,
        "formalize_loaded_transaction_data_size": actual.formalize_loaded_transaction_data_size,
        "disable_zk_elgamal_proof_program": actual.disable_zk_elgamal_proof_program,
        "reenable_zk_elgamal_proof_program": actual.reenable_zk_elgamal_proof_program,
        "delay_commission_updates": actual.delay_commission_updates,
        "raise_cpi_nesting_limit_to_8": actual.raise_cpi_nesting_limit_to_8,
        "increase_cpi_account_info_limit": actual.increase_cpi_account_info_limit,
        "poseidon_enforce_padding": actual.poseidon_enforce_padding,
        "fix_alt_bn128_pairing_length_check": actual.fix_alt_bn128_pairing_length_check,
        "alt_bn128_little_endian": actual.alt_bn128_little_endian,
        "create_account_allow_prefund": actual.create_account_allow_prefund,
        "bls_pubkey_management_in_vote_account": actual.bls_pubkey_management_in_vote_account,
        "enable_alt_bn128_g2_syscalls": actual.enable_alt_bn128_g2_syscalls,
        "commission_rate_in_basis_points": actual.commission_rate_in_basis_points,
        "custom_commission_collector": actual.custom_commission_collector,
        "enable_bls12_381_syscall": actual.enable_bls12_381_syscall,
        "block_revenue_sharing": actual.block_revenue_sharing,
        "vote_account_initialize_v2": actual.vote_account_initialize_v2,
        "direct_account_pointers_in_program_input": actual.direct_account_pointers_in_program_input,
        "loader_v3_minimum_extend_program_size": actual.loader_v3_minimum_extend_program_size,
        "enable_sha512_syscall": actual.enable_sha512_syscall,
        "relax_post_exec_min_balance_check": actual.relax_post_exec_min_balance_check,
        "define_ltds_fee_only_semantics": actual.define_ltds_fee_only_semantics,
        "relax_fee_payer_constraint": actual.relax_fee_payer_constraint,
        "loader_v3_set_program_data_to_elf_length": actual.loader_v3_set_program_data_to_elf_length,
        "loaderv3_programdata_size_floor": actual.loaderv3_programdata_size_floor,
    });
    assert_eq!(observed, profile["flags"], "runtime feature flags differ");
    observed
}

fn read(dir: &Path, name: &str) -> Vec<u8> {
    fs::read(dir.join(name)).unwrap_or_else(|e| panic!("read {name}: {e}"))
}

#[allow(deprecated)]
fn setup_sysvars(m: &mut Mollusk, dir: &Path, out: &Path) -> Vec<Value> {
    let sv = m.sysvars_mut();
    // Decode the identical fixture's explicit byte values, not the current bank.
    sv.clock = bincode::deserialize::<Clock>(&read(dir, "clock-before.bin")).expect("clock");
    sv.rent = Rent {
        lamports_per_byte: 3480,
        exemption_threshold: 2.0_f64.to_le_bytes(),
        burn_percent: 50,
    };
    sv.epoch_rewards = Default::default();
    assert!(!sv.epoch_rewards.active);
    let sysvars = m.sysvars();
    for (name, observed) in [
        ("clock-before.bin", sysvars.keyed_account_for_clock_sysvar().1.data),
        ("rent-before.bin", sysvars.keyed_account_for_rent_sysvar().1.data),
        ("epoch-rewards-before.bin", sysvars.keyed_account_for_epoch_rewards_sysvar().1.data),
    ] {
        assert_eq!(observed, read(dir,name), "sysvar byte mismatch: {name}");
    }
    // Preserve all actual default/explicit sysvars, including those absent
    // from the Lean fixture. No claim of identical full bank configurations.
    let mut records = vec![];
    for (idx, (key, a)) in sysvars.get_all_keyed_sysvar_accounts().iter().enumerate() {
        let file = format!("mollusk-sysvar-{idx}.bin");
        fs::write(out.join(&file), &a.data).unwrap();
        records.push(json!({"file":file, "address":key.to_string(),
                           "metadata":meta(key,a)}));
    }
    records
}

fn run_case(m: &Mollusk, dir: &Path, out: &Path, label: &str, signed: bool) -> Value {
    let stake_key = Pubkey::new_from_array([1;32]);
    let authority_key = Pubkey::new_from_array([2;32]);
    let accounts = vec![
        (STAKE_ID, Account{lamports:1, data:read(dir,"program-before.bin"),
            owner:LOADER_V3, executable:true, rent_epoch:0}),
        (stake_key, Account{lamports:2_002_282_880, data:read(dir,"stake-before.bin"),
            owner:STAKE_ID, executable:false, rent_epoch:0}),
        (authority_key, Account{lamports:1_000_000_000, data:read(dir,"authority-before.bin"),
            owner:system_program::ID, executable:false, rent_epoch:0}),
    ];
    let instruction = Instruction{
        program_id:STAKE_ID,
        accounts:vec![AccountMeta::new(stake_key,false),
                      AccountMeta::new_readonly(authority_key,signed)],
        data:read(dir,"deactivate-instruction.bin"),
    };
    assert_eq!(instruction.data,vec![5,0,0,0]);
    let result=m.process_instruction(&instruction,&accounts);
    let raw_error=result.raw_result.as_ref().err().map(|e|format!("{e:?}"));
    let ok=result.raw_result.is_ok();
    let rent_ok=!ok || result.program_result==ProgramResult::Success;
    assert_eq!(ok,signed,"unexpected raw result in {label}: {raw_error:?}");
    if !signed {
        assert_eq!(raw_error.as_deref(),Some("MissingRequiredSignature"));
    }
    assert!(rent_ok,"successful program failed subsequent runtime rent check");
    assert!(result.return_data.is_empty(),"unexpected return data");
    assert!(result.compute_units_consumed>0 && result.compute_units_consumed<=200_000);
    assert_eq!(result.resulting_accounts.len(),accounts.len());
    let mut before=vec![];
    let mut after=vec![];
    for (i,(key,original)) in accounts.iter().enumerate() {
        let hits:Vec<_>=result.resulting_accounts.iter().filter(|(k,_)|k==key).collect();
        assert_eq!(hits.len(),1,"missing/duplicate resulting account");
        let account=&hits[0].1;
        before.push(meta(key,original));
        after.push(meta(key,account));
        fs::write(out.join(format!("{label}-account-{i}.bin")),&account.data).unwrap();
    }
    fs::write(out.join(format!("{label}-return.bin")),&result.return_data).unwrap();
    let evidence=json!({"schema":"thus-mollusk-deactivate-v1","case":label,
        "signedFlag":signed,"rawSuccess":ok,"rawError":raw_error,
        "runtimeRentAccepted":if ok {Some(rent_ok)} else {None},
        "computeBefore":200000,"computeConsumed":result.compute_units_consumed,
        "before":before,"after":after,"committed":false,
        "failedStateKind":if ok {"not-applicable"} else {"mollusk-returned-original-accounts"}});
    fs::write(out.join(format!("{label}-mollusk.json")),serde_json::to_string_pretty(&evidence).unwrap()).unwrap();
    println!("{label}: rawSuccess={ok}; compute={}",result.compute_units_consumed);
    evidence
}

fn main() {
    let args:Vec<_>=std::env::args().skip(1).collect();
    assert_eq!(args.len(),4,"fixture-dir ELF profile-json output-dir");
    let dir=Path::new(&args[0]); let out=Path::new(&args[3]);
    let elf=fs::read(&args[1]).expect("captured ELF");
    assert_eq!(elf.len(),212056);
    assert_eq!(&read(dir,"programdata-before.bin")[45..],elf.as_slice());
    let profile:Value=serde_json::from_slice(&fs::read(&args[2]).unwrap()).unwrap();
    assert_eq!(profile["slot"],json!(469268065));
    let mut m=Mollusk::default();
    m.config.panic=false;
    let observed=setup_features(&mut m,&profile);
    m.set_compute_unit_limit(200_000);
    assert_eq!(m.compute_budget().compute_unit_limit,200_000);
    let sysvars=setup_sysvars(&mut m,dir,out);
    m.add_program_with_loader_and_elf(&STAKE_ID,&LOADER_V3,&elf);
    let settings=json!({"schema":1,"molluskVersion":"0.18.1",
        "featureSlot":469268065,"actualFeatureFlags":observed,
        "computeLimit":m.compute_budget().compute_unit_limit,
        "sysvars":sysvars,"loader":"upgradeable-v3; program cache preloaded from exact ELF",
        "fullRuntimeEquivalenceClaimed":false});
    fs::write(out.join("mollusk-settings.json"),serde_json::to_string_pretty(&settings).unwrap()).unwrap();
    run_case(&m,dir,out,"authorized",true);
    run_case(&m,dir,out,"unsigned",false);
}
