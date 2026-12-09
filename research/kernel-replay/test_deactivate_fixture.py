import json
from pathlib import Path
import tempfile
import unittest
from deactivate_fixture import fixtures, stake_bytes, sha, verify, EPOCH, MAX

class RawFixtureTests(unittest.TestCase):
    def test_exact_change_and_padding(self):
        before,after=stake_bytes(MAX),stake_bytes(EPOCH)
        self.assertEqual(len(before),200)
        self.assertEqual(before[:172],after[:172])
        self.assertEqual(before[180:],after[180:])
        self.assertEqual(after[197:],b'\xa5\x5a\x11')
        self.assertEqual(int.from_bytes(after[172:180],'little'),EPOCH)
        self.assertEqual(len(fixtures()['clock-before.bin']),40)
        self.assertEqual(len(fixtures()['epoch-rewards-before.bin']),81)
    def test_raw_comparison_fails_closed(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            inputs={**fixtures(),'program-before.bin':b'program','programdata-before.bin':b'programdata'}
            for name,raw in inputs.items():
                (p/name).write_bytes(raw)
            (p/'deactivate-fixture.json').write_text(json.dumps({'sha256':{k:sha(v) for k,v in inputs.items()},'elfSha256':'a'*64}))
            for label,status,data in [('authorized','success',stake_bytes(EPOCH)),('unsigned','missing-signature',stake_bytes(MAX))]:
                (p/(label+'-result.json')).write_text(json.dumps(dict(schema='thus-stake-deactivate-v1',case=label,status=status,committed=False,kernelExecution=False,accountMetadataUnchanged=True,keysUnchanged=True,computeBefore=200000,computeAfter=190000)))
                for n,raw in enumerate([b'program',data,b'']):
                    (p/f'{label}-account-{n}.bin').write_bytes(raw)
                (p/(label+'-return.bin')).write_bytes(b'')
            verify(p)
            (p/'authorized-account-1.bin').write_bytes(stake_bytes(EPOCH)[:-1]+b'\0')
            with self.assertRaisesRegex(ValueError,'exact account data mismatch'):
                verify(p)
            (p/'authorized-account-1.bin').write_bytes(stake_bytes(EPOCH))
            (p/'clock-before.bin').write_bytes(bytes(40))
            with self.assertRaisesRegex(ValueError,'input changed'):
                verify(p)
if __name__=='__main__':
    unittest.main()
