import unittest
from gen_kernel_terms import balanced, byte_terms, word_terms
from audit_stake_kernel import audit, NAMES

class KernelLinkTests(unittest.TestCase):
    def test_literal_generation(self):
        self.assertEqual(balanced(['a','b','c','d']),'((a ++ b) ++ (c ++ d))')
        s=byte_terms(bytes(range(129)),'sample')
        self.assertIn('ByteArray.mk #[128]',s)
        self.assertIn('def sample : ByteArray := (sampleChunk0 ++ sampleChunk1)',s)
        self.assertIn('0xffffffffffffffff',word_terms([2**64-1]))
    def test_audit_fails_closed(self):
        log='\n'.join(f"'{n}' depends on axioms: [propext, Quot.sound]" for n in sorted(NAMES))
        self.assertEqual(audit(log)['targets'],4)
        for bad in (log.replace('Quot.sound','sorryAx'),log.replace('propext','Lean.ofReduceBool'),
                    log.splitlines()[0],log+'\n'+log):
            with self.assertRaises(ValueError):
                audit(bad)
if __name__=='__main__':
    unittest.main()
