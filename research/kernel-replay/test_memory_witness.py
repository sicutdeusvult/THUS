import unittest
import random
from gen_memory_witness import compress, flatten, write, store, size, term

class CompactBufferTests(unittest.TestCase):
    def test_large_uniform_buffer(self):
        raw=bytes(262144)
        t=compress(raw)
        self.assertEqual(t,('fill',262144,0))
        w=store(t,4094,0x1122334455667788,8)
        self.assertEqual(size(w),len(raw))
        self.assertEqual(flatten(w),raw[:4094]+bytes.fromhex('8877665544332211')+raw[4102:])
        self.assertLess(len(term(w)),1000)
    def test_seeded_mixed_regions_and_bounds(self):
        rng=random.Random(20261209)
        for _ in range(100):
            raw=bytes(rng.randrange(256) for _ in range(rng.randrange(1,512)))+bytes(rng.randrange(512))
            t=compress(raw)
            self.assertEqual(flatten(t),raw)
            expected=bytearray(raw)
            for _ in range(16):
                i=rng.randrange(len(raw)+8);v=rng.randrange(256)
                t=write(t,i,v)
                if i<len(expected):expected[i]=v
                self.assertEqual(size(t),len(raw))
                self.assertEqual(flatten(t),expected)
    def test_cross_boundary_and_noop(self):
        raw=b'\x00'*128+b'\x11'*64
        t=compress(raw)
        self.assertEqual(write(t,0,0),t)
        self.assertEqual(write(t,len(raw),99),t)
        self.assertEqual(flatten(store(t,126,0x0102030405060708,8)),
            raw[:126]+bytes.fromhex('0807060504030201')+raw[134:])
if __name__=='__main__':
    unittest.main()
