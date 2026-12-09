import unittest
from verify import HANDS, compare, read_json, validate_audit

def fixture():
    cases = [{'id': cid, 'ix': 'delegate_stake'} for cid in sorted(HANDS)]
    cases.append({'id': 's2-000000', 'ix': 'deactivate'})
    model = [{'id': c['id'], 'ok': True, 'error': None,
              'stake_account_after': {'lamports': 9007199254740993, 'state': None},
              'other_after': [], 'return_data_hex': None} for c in cases]
    elf = [{**m, 'cu': 100, 'rent_ok': True} for m in model]
    elf[-1]['rent_ok'] = False
    return cases, elf, model

class VerificationTests(unittest.TestCase):
    def compare_fixture(self, c, e, m):
        return compare(c, e, m, 1, require_coverage=False)

    def test_exact_results_and_rent_separation(self):
        c,e,m = fixture()
        result = self.compare_fixture(c,e,m)
        self.assertEqual(result['matched'], 5)
        self.assertEqual(result['rawSuccessButRuntimeRentRejected'], 1)

    def test_integer_precision_and_return_data(self):
        c,e,m = fixture()
        m[-1]['stake_account_after'] = {'lamports': 9007199254740992, 'state': None}
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            self.compare_fixture(c,e,m)
        c,e,m = fixture()
        m[-1]['return_data_hex'] = '00'
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            self.compare_fixture(c,e,m)

    def test_missing_extra_duplicate_and_reordered_cases(self):
        c,e,m = fixture()
        for bad in (m[:-1], m+[m[-1]], [m[1],m[0],*m[2:]]):
            with self.assertRaises(ValueError):
                self.compare_fixture(c,e,bad)
        c[-1] = c[0]
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            self.compare_fixture(c,e,m)

    def test_missing_fields_and_harness_panic(self):
        c,e,m = fixture()
        del m[-1]['return_data_hex']
        with self.assertRaisesRegex(ValueError, 'missing comparison field'):
            self.compare_fixture(c,e,m)
        c,e,m = fixture()
        e[-1].update(ok=False,error='HarnessPanic: failure')
        with self.assertRaisesRegex(ValueError, 'panic'):
            self.compare_fixture(c,e,m)

    def test_typed_values_and_coverage(self):
        c,e,m = fixture()
        m[-1]['stake_account_after'] = {'lamports': '9007199254740993', 'state': None}
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            self.compare_fixture(c,e,m)
        c,e,m = fixture()
        with self.assertRaisesRegex(ValueError,'coverage'):
            compare(c,e,m,1)

    def test_duplicate_json_keys(self):
        with self.assertRaisesRegex(ValueError,'duplicate JSON key'):
            read_json('{"id":"a","id":"b"}')

    def test_audit_and_apostrophe(self):
        source = "#print axioms StakeModel.SameShape.rfl'\n#print axioms StakeModel.test\n"
        log = "'StakeModel.SameShape.rfl'' does not depend on any axioms\n'StakeModel.test' depends on axioms: [propext, Quot.sound]\n"
        self.assertEqual(validate_audit(source,log,2)['targets'],2)
        for bad in (log.replace('Quot.sound','sorryAx'),log.replace('propext','Lean.ofReduceBool'),log.splitlines()[0],log+log):
            with self.assertRaises(ValueError):
                validate_audit(source,bad,2)

if __name__ == '__main__':
    unittest.main()
