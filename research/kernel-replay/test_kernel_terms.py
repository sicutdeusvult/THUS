import unittest
import re
from pathlib import Path
import random
from gen_kernel_terms import balanced, byte_terms, word_terms, nat_chunks, page_tree, flatten_tree, paged_terms, PAGE_CHUNK
from audit_stake_kernel import audit, NAMES, SLICE_NAMES, ENTRY_NAMES, PREFIX_NAMES, MEMORY_NAMES, MEMORY_WITNESS_NAMES, FLAT_MEMORY_NAMES, ACCESS_NAMES, STEP_NAMES, HOST_NAMES, FLAT_SLICE_NAMES, FAST_NAMES, CHAIN_NAMES

def eval_page(term):
    """Independent evaluation of a generated page term."""
    if term.startswith('(ThusFast.natChunks ['):
        values=[int(v,16) for v in term[len('(ThusFast.natChunks ['):-2].split(',')]
        return sum(v<<(8*PAGE_CHUNK*i) for i,v in enumerate(values))
    return int(term,16)

def eval_tree(term, span):
    """Independent model of PTree.toList on a generated tree term."""
    term=term.strip()
    if term=='.zero':
        return bytes(span)
    if term.startswith('(.page '):
        return eval_page(term[len('(.page '):-1]).to_bytes(span,'little')
    assert term.startswith('(.node ') and term.endswith(')')
    body=term[len('(.node '):-1]
    depth=0
    for i,ch in enumerate(body):
        if ch=='(':
            depth+=1
        elif ch==')':
            depth-=1
        elif ch.isspace() and depth==0:
            left,right=body[:i],body[i:]
            return eval_tree(left,span//2)+eval_tree(right,span-span//2)
    raise AssertionError('malformed node')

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
    def test_paged_literals_denote_the_exact_bytes(self):
        self.assertEqual(nat_chunks(bytes(5000)),'0')
        self.assertEqual(nat_chunks(b'\x34\x12'),'0x1234')
        two=nat_chunks(b'\x01'+bytes(PAGE_CHUNK-1)+b'\x02')
        self.assertEqual(two,'(ThusFast.natChunks [0x1,0x2])')
        self.assertEqual(eval_page(two),1+(2<<(8*PAGE_CHUNK)))
        self.assertEqual(page_tree(bytes(64),3),'.zero')
        rng=random.Random(20261210)
        for depth in range(5):
            for size in (1,2,3,7,64,1025,4097,10001):
                raw=bytes(rng.randrange(256) for _ in range(size))
                if size>64:
                    raw=raw[:size//3]+bytes(size//3)+raw[2*(size//3):]
                term=page_tree(raw,depth)
                self.assertEqual(flatten_tree(raw,depth),raw)
                self.assertEqual(eval_tree(term,len(raw)),raw)
        s=paged_terms(bytes(range(200))*20,'sampleBytes',2)
        self.assertIn('def sampleBuf : ThusFast.PBuf :=',s)
        self.assertIn('⟨4000, 2, (.node ',s)
        self.assertIn('def sampleBytes : ByteArray := sampleBuf.toBytes',s)
        with self.assertRaises(ValueError):
            paged_terms(b'','emptyBytes',1)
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
        for name in ('ThusPaged.lean','ThusFastVm.lean','ThusFastHost.lean','ThusFastStake.lean',
                     'ThusFastAudit.lean','ThusFastExport.lean'):
            self.assertIn(name,required)
        self.assertEqual(required-set(names),set(),'missing driver inputs in capture manifest')

    def test_partial_audits_cannot_satisfy_full_gate(self):
        for names in (SLICE_NAMES,ENTRY_NAMES,PREFIX_NAMES,MEMORY_NAMES,MEMORY_WITNESS_NAMES,FLAT_MEMORY_NAMES,ACCESS_NAMES,STEP_NAMES,HOST_NAMES,FLAT_SLICE_NAMES,FAST_NAMES,CHAIN_NAMES):
            log='\n'.join(f"'{n}' does not depend on any axioms" for n in sorted(names))
            self.assertEqual(audit(log,names)['targets'],len(names))
            with self.assertRaises(ValueError):
                audit(log)
    def test_paged_audit_file_names_every_gate_once(self):
        root=Path(__file__).resolve().parent
        listed=re.findall(r'^#print axioms (\S+)$',(root/'ThusFastAudit.lean').read_text(),re.M)
        self.assertEqual(len(listed),len(set(listed)))
        self.assertEqual(set(listed),FAST_NAMES)
        script=(root/'run-stake-kernel.sh').read_text()
        chain=re.search(r"cat > ThusChainAudit\.lean <<'LEAN'\n(.*?)\nLEAN",script,re.S)
        self.assertIsNotNone(chain)
        self.assertEqual(set(re.findall(r'^#print axioms (\S+)$',chain.group(1),re.M)),CHAIN_NAMES)
        # The two original statements must be unchanged and free of native evaluation.
        for label,flag in (('Unsigned','false'),('Authorized','true')):
            source=(root/f'ThusKernel{label}.lean').read_text()
            self.assertIn(f'theorem kernel_{label.lower()} : witness {flag} = true :=',source)
            for banned in ('native_decide','sorry','axiom ','ofReduceBool','implemented_by','unsafe'):
                self.assertNotIn(banned,source)
        for name in ('ThusPaged.lean','ThusFastVm.lean','ThusFastHost.lean','ThusFastStake.lean'):
            source=(root/name).read_text()
            for banned in ('native_decide','sorry','ofReduceBool','implemented_by','unsafe','\naxiom '):
                self.assertNotIn(banned,source,name)
if __name__=='__main__':
    unittest.main()
