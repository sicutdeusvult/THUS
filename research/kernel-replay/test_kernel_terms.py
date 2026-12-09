import unittest
import re
from pathlib import Path
from gen_kernel_terms import balanced, byte_terms, word_terms
from audit_stake_kernel import audit, NAMES, SLICE_NAMES, ENTRY_NAMES, PREFIX_NAMES, MEMORY_NAMES, MEMORY_WITNESS_NAMES, FLAT_MEMORY_NAMES, ACCESS_NAMES, STEP_NAMES, HOST_NAMES, FLAT_SLICE_NAMES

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
    def test_isolated_kernel_bundle_has_all_driver_inputs(self):
        root=Path(__file__).resolve().parents[2]
        workflow=(root/'.github/workflows/kernel-replay.yml').read_text()
        match=re.search(r'cp research/kernel-replay/\{([^}]+)\} "\$bundle/"',workflow)
        self.assertIsNotNone(match,'missing capture bundle manifest')
        names=match.group(1).split(',')
        self.assertEqual(len(names),len(set(names)))
        for name in names:
            self.assertTrue((root/'research/kernel-replay'/name).is_file(),name)
        script=(root/'research/kernel-replay/run-stake-kernel.sh').read_text()
        refs=re.findall(r'"\$bundle"/([A-Za-z0-9_.-]+\.(?:lean|py|json|sh|rs))|"\$bundle/([A-Za-z0-9_.-]+\.(?:lean|py|json|sh|rs))"',script)
        required={a or b for a,b in refs}
        self.assertIn('ThusFlatMemory.lean',required)
        self.assertEqual(required-set(names),set(),'missing driver inputs in capture manifest')

    def test_partial_audits_cannot_satisfy_full_gate(self):
        for names in (SLICE_NAMES,ENTRY_NAMES,PREFIX_NAMES,MEMORY_NAMES,MEMORY_WITNESS_NAMES,FLAT_MEMORY_NAMES,ACCESS_NAMES,STEP_NAMES,HOST_NAMES,FLAT_SLICE_NAMES):
            log='\n'.join(f"'{n}' does not depend on any axioms" for n in sorted(names))
            self.assertEqual(audit(log,names)['targets'],len(names))
            with self.assertRaises(ValueError):
                audit(log)
if __name__=='__main__':
    unittest.main()
