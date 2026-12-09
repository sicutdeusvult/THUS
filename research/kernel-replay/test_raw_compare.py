import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from raw_compare import (compare, check_profile, expected_meta, sha, pubkey_hex, fixtures,
                         stake_bytes, EPOCH, MAX, STAKE, LOADER)
from verify import git_blob

class RawComparisonTests(unittest.TestCase):
    def test_feature_mismatch_rejected(self):
        src='\n'.join(f'pub f{i}: bool,' for i in range(51))
        active='\n'.join(f'(.f{i}, 1)' for i in range(253))
        snap=json.dumps({'slot':469268065,'features':{str(i):1 for i in range(313)}}).encode()
        profile={'schema':1,'slot':469268065,'molluskVersion':'0.18.1','agaveVersion':'4.4.2',
                 'featureSnapshotBlob':git_blob(snap),'flags':{f'f{i}':True for i in range(51)},
                 'activations':{f'f{i}':1 for i in range(51)}}
        check_profile(profile,snap,active,src)
        profile['flags']['f3']=False
        with self.assertRaisesRegex(ValueError,'active feature mapping mismatch'):
            check_profile(profile,snap,active,src)
    def test_exact_raw_output_and_scope(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); s=root/'svm'; m=root/'mollusk'; s.mkdir(); m.mkdir()
            elf=bytes(212056); digest=sha(elf)
            profile={'flags':{'example':True}}
            identity={'exactPinMatch':True,'sha256':digest,'commitment':'finalized',
                      'program':STAKE,'contextSlot':99}
            inputs={**fixtures(),'program-before.bin':bytes(36),'programdata-before.bin':bytes(45)+elf}
            for name,b in inputs.items(): (s/name).write_bytes(b)
            def dump(path,value): path.write_text(json.dumps(value))
            dump(s/'deactivate-fixture.json',{'elfSha256':digest,'captureSlot':99,'featureSlot':469268065,
                 'clockIsHistoricalObservation':False,'sha256':{k:sha(v) for k,v in inputs.items()}})
            sysvars=[]
            for i,(address,data) in enumerate([
                ('SysvarC1ock11111111111111111111111111111111',inputs['clock-before.bin']),
                ('SysvarRent111111111111111111111111111111111',inputs['rent-before.bin']),
                ('SysvarEpochRewards1111111111111111111111111',inputs['epoch-rewards-before.bin']),
                *[(f'extra-{j}',b'') for j in range(5)]
            ]):
                file=f'mollusk-sysvar-{i}.bin';(m/file).write_bytes(data)
                sysvars.append({'file':file,'address':address,'metadata':{'dataBytes':len(data)}})
            dump(m/'mollusk-settings.json',dict(schema=1,molluskVersion='0.18.1',featureSlot=469268065,
                 computeLimit=200000,actualFeatureFlags=profile['flags'],fullRuntimeEquivalenceClaimed=False,sysvars=sysvars))
            cases=[]
            for label,signed,expected in [('authorized',True,stake_bytes(EPOCH)),('unsigned',False,stake_bytes(MAX))]:
                values=[bytes(36),expected,b'']
                for i,b in enumerate(values):
                    for folder in (s,m): (folder/f'{label}-account-{i}.bin').write_bytes(b)
                for folder in (s,m): (folder/(label+'-return.bin')).write_bytes(b'')
                status='success' if signed else 'missing-signature'
                dump(s/(label+'-result.json'),dict(case=label,status=status,committed=False,
                     accountMetadataUnchanged=True,keysUnchanged=True,kernelExecution=False,computeBefore=200000,computeAfter=190000))
                meta=expected_meta([len(b) for b in values])
                dump(m/(label+'-mollusk.json'),dict(schema='thus-mollusk-deactivate-v1',case=label,
                     rawSuccess=signed,signedFlag=signed,committed=False,rawError=None if signed else 'MissingRequiredSignature',
                     runtimeRentAccepted=True if signed else None,failedStateKind='not-applicable' if signed else 'mollusk-returned-original-accounts',
                     before=meta,after=meta,computeBefore=200000,computeConsumed=9000))
                cases.append(dict(case=label,exactExpectedBytesMatch=True,accountDataSha256=[sha(b) for b in values]))
            dump(s/'deactivate-evidence.json',dict(elfSha256=digest,featureSlot=469268065,kernelStakeExecution=False,transactionCommitVerified=False,cases=cases))
            with patch('raw_compare.ELF_HASH',digest):
                result=compare(s,m,profile,elf,identity)
                self.assertEqual(result['matchedCases'],2)
                self.assertFalse(result['fullRuntimeEquivalence'])
                self.assertFalse(result['cases'][0]['computeCountsEqual'])
                (m/'authorized-account-1.bin').write_bytes(stake_bytes(EPOCH)[:-1]+b'\0')
                with self.assertRaisesRegex(ValueError,'raw account bytes differ'):
                    compare(s,m,profile,elf,identity)
                (m/'authorized-account-1.bin').write_bytes(stake_bytes(EPOCH))
                value=json.loads((m/'unsigned-mollusk.json').read_text())
                value['rawError']='IncorrectProgramId'
                dump(m/'unsigned-mollusk.json',value)
                with self.assertRaisesRegex(ValueError,'wrong Mollusk outcome'):
                    compare(s,m,profile,elf,identity)
if __name__=='__main__':
    unittest.main()
