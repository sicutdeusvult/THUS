//! Local V2 fixture crate root. Staged at the unchanged reviewed manifest's
//! lib path, with an explicit source map in the input artifact.
#[cfg(not(target_os = "solana"))]
compile_error!("V2 SBF fixture requires the actual Solana target");
#[path = "../farm-v2/native-policy.rs"]
mod policy;
