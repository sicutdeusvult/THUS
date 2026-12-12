// Dependency-free compiler smoke; not a Farm program. Never deploy.
#[no_mangle]
pub extern "C" fn entrypoint(_input: *mut u8) -> u64 { 0 }
