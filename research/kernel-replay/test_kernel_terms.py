import unittest
from gen_kernel_terms import balanced, byte_terms, word_terms
from audit_stake_kernel import audit, NAMES, SLICE_NAMES, ENTRY_NAMES, PREFIX_NAMES, MEMORY_NAMES, MEMORY_WITNESS_NAMES, FLAT_MEMORY_NAMES

class KernelLinkTests(unittest.TestCase):
    def test_literal_generation(self):
        self.assertEqual(balanced(['a','b','c','d']),'((a ++ b) ++ (c ++ d))')
        s=byte_terms(bytes(range(129)),'sample')
        self.assertIn('private def sampleChunk1 : List UInt8 := [128]',s)
        self.assertIn('def sample : ByteArray := ByteArray.mk (Array.mk (sampleChunk0 ++ sampleChunk1))',s)
        self.assertIn('0xffffffffffffffff',word_terms([2**64-1]))
        repeated=byte_terms(bytes(256),'zeros')
        self.assertIn('List.replicate 128 0',repeated)
        self.assertNotIn('private def zerosChunk1',repeated)
        self.assertIn('(zerosChunk0 ++ zerosChunk0)',repeated)
    def test_audit_fails_closed(self):
        log='\n'.join(f"'{n}' depends on axioms: [propext, Quot.sound]" for n in sorted(NAMES))
        self.assertEqual(audit(log)['targets'],4)
        for bad in (log.replace('Quot.sound','sorryAx'),log.replace('propext','Lean.ofReduceBool'),
                    log.splitlines()[0],log+'\n'+log):
            with self.assertRaises(ValueError):
                audit(bad)
    def test_partial_audits_cannot_satisfy_full_gate(self):
        for names in (SLICE_NAMES,ENTRY_NAMES,PREFIX_NAMES,MEMORY_NAMES,MEMORY_WITNESS_NAMES,FLAT_MEMORY_NAMES):
            log='\n'.join(f"'{n}' does not depend on any axioms" for n in sorted(names))
            self.assertEqual(audit(log,names)['targets'],len(names))
            with self.assertRaises(ValueError):
                audit(log)
if __name__=='__main__':
    unittest.main()
