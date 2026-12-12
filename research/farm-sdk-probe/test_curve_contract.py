import unittest
from curve_contract import contract, git_blob, verified_text

# Deliberately minimal snippets: parser behavior only, not runtime fixtures.
SOURCES = (
    "define_syscall!(fn sol_curve_validate_point(curve_id: u64, point_addr: *const u8, result: *mut u8) -> u64);",
    '#[cfg(target_feature = "static-syscalls")] extern "C" fn() #[cfg(not(target_feature = "static-syscalls"))] extern "C" {}',
    '''register_feature_gated_function!(result, curve25519_syscall_enabled, "sol_curve_validate_point", SyscallCurvePointValidation::vm,)?;
    SyscallCurvePointValidation, fn rust(invoke_context: &mut InvokeContext, curve_id: u64, point_addr: u64, _arg3: u64, _arg4: u64, _arg5: u64,
    memory_mapping: &mut MemoryMapping) -> Result<u64, Error> {
    CURVE25519_EDWARDS => { let cost = budget.curve25519_edwards_validate_point_cost;
    consume_compute_meter(invoke_context,cost)?;
    let point = translate_type::<edwards::PodEdwardsPoint>(memory_mapping,point_addr)?;
    if edwards::validate_edwards(point) { Ok(0) } else { Ok(1) } }
    CURVE25519_RISTRETTO => {}''',
    '''pub struct PodEdwardsPoint(pub [u8;32]);
    compressed_edwards_y.decompress().is_some()
    solana_define_syscall::definitions::sol_curve_validate_point(CURVE25519_EDWARDS, &point.0 as *const u8, &mut validate_result,);
    result == 0''',
    "pub const CURVE25519_EDWARDS: u64 = 0;",
)

class CurveContractTests(unittest.TestCase):
    def test_contract(self):
        facts = contract(*SOURCES)
        self.assertEqual(facts["returnValid"], 0)
        self.assertFalse(facts["actualSbfExecutionVerified"])
        self.assertFalse(facts["runtimeOwnerCurveCheckResolved"])
    def change(self, idx, old, new):
        sources = list(SOURCES)
        self.assertIn(old, sources[idx])
        sources[idx] = sources[idx].replace(old, new)
        with self.assertRaises(ValueError):
            contract(*sources)
    def test_wrong_abi(self):
        self.change(0, "result: *mut u8", "result: u64")
    def test_wrong_selector(self):
        self.change(4, "= 0", "= 1")
    def test_wrong_return(self):
        self.change(2, "Ok(0)", "Ok(2)")
    def test_missing_gate(self):
        self.change(2, "curve25519_syscall_enabled", "other_feature")
    def test_wrong_point_size(self):
        self.change(3, "[u8;32]", "[u8;64]")
    def test_changed_blob(self):
        self.assertEqual(verified_text(b"source", git_blob(b"source")), "source")
        with self.assertRaises(ValueError):
            verified_text(b"other", git_blob(b"source"))
