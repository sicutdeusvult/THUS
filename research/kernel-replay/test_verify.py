import json
from pathlib import Path
import tempfile
import unittest
from verify import audit, convert, feature_source, git_blob, key_prefix, check_loader, NAMES

class VerificationTests(unittest.TestCase):
    def test_base58(self):
        self.assertEqual(key_prefix('1'*32),0)
        for key in ('0'*32,'1','1'*33,'z'*44):
            with self.assertRaises(ValueError):
                key_prefix(key)

    def test_feature_conversion_and_pins(self):
        s=json.dumps({'slot':5,'features':{'1'*32:3,'1'*31+'2':'pending'}}).encode()
        # The second address changes its last byte, not its first eight:
        # an id-prefix collision must never silently select a feature.
        definitions=b'  | .first => 0x0\n  | .second => 0x1\n'
        pin={'featureSnapshotBlob':git_blob(s),'featureDefinitionsBlob':git_blob(definitions),
             'featureSlot':5,'featureCount':2,'activeFeatures':1}
        with self.assertRaisesRegex(ValueError,'duplicate feature prefix'):
            convert(s,definitions,pin)
        s=json.dumps({'slot':5,'features':{'1'*32:3}}).encode()
        definitions=b'  | .first => 0x0\n'
        pin.update(featureSnapshotBlob=git_blob(s),featureDefinitionsBlob=git_blob(definitions),
                   featureCount=1,activeFeatures=1)
        self.assertEqual(convert(s,definitions,pin),[('first',3)])
        self.assertIn('(.first, 3)',feature_source([('first',3)],5))
        with self.assertRaisesRegex(ValueError,'blob mismatch'):
            convert(s+b' ',definitions,pin)

    def test_axiom_allowlist(self):
        log='\n'.join(f"'{n}' depends on axioms: [propext, Quot.sound]" for n in sorted(NAMES))
        self.assertEqual(audit(log)['targets'],6)
        for bad in (log.replace('Quot.sound','sorryAx'),log.replace('propext','Lean.ofReduceBool'),
                    log+'\n'+log,log.splitlines()[0]):
            with self.assertRaises(ValueError):
                audit(bad)

    def test_loader_word_binding(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            r={'schema':'thus-svm-loader-v1','featureSlot':5,'activeFeatures':1,
               'elfBytes':16,'sbpfVersion':0,'imageBytes':16,'textAt':8,'textBytes':8,
               'textWords':1,'entryPc':0,'verifierAccepted':True,
               'stakeInstructionExecuted':False,'kernelElfExecution':False}
            pin={'featureSlot':5,'activeFeatures':1,'elfBytes':16,'elfSha256':'a'*64}
            identity={'exactPinMatch':True,'commitment':'finalized','bytes':16,'sha256':'a'*64,
                      'upgradeAuthority':None,'contextSlot':10}
            (p/'loader-result.json').write_text(json.dumps(r))
            (p/'loaded-image.bin').write_bytes(bytes(8)+(149).to_bytes(8,'little'))
            (p/'loaded-words.json').write_text('["149"]')
            self.assertEqual(check_loader(p,pin,identity)['textWords'],1)
            (p/'loaded-words.json').write_text('["148"]')
            with self.assertRaisesRegex(ValueError,'word mismatch'):
                check_loader(p,pin,identity)
            (p/'loaded-words.json').write_text('["149"]')
            r['kernelElfExecution']=True
            (p/'loader-result.json').write_text(json.dumps(r))
            with self.assertRaisesRegex(ValueError,'scope'):
                check_loader(p,pin,identity)
if __name__=='__main__':
    unittest.main()
