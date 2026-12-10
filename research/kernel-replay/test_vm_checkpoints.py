import json
import tempfile
import unittest
from pathlib import Path
from verify_vm_checkpoints import verify_case

class Checkpoints(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.rows = []
        for n in (0, 64, 65):
            self.rows.append(dict(stepAttempts=n,pc=9776+n,computeLeft=200000-n,
                registers=[0]*16,frames=[],resizeDelta=0,rodataBytes=1,stackBytes=262144,
                heapBytes=1,input=[dict(vaddrOffset=0,addressSpaceReserved=4,writable=True,hostBase=0,bytes=1)]))
            for suffix,data in (("stack",bytes(262144)),("heap",b"\x00"),("input-0",b"\x00")):
                (self.root/f"unsigned-vm-{n}-{suffix}.bin").write_bytes(data)
        (self.root/"unsigned-vm-rodata.bin").write_bytes(b"\x01")
        (self.root/"unsigned-native-checkpoints.json").write_text(json.dumps(dict(case="unsigned",
            stepAttempts=65,expectedOutcomeMatched=True,kernelChecked=False,
            checkpoints=[{k:r[k] for k in ("stepAttempts","pc","computeLeft")} for r in self.rows])))
        self.save()
    def save(self):
        (self.root/"unsigned-vm-checkpoints.json").write_text(json.dumps(dict(schema="thus-native-vm-checkpoints-v1",
            case="unsigned",kernelChecked=False,hostEnvironmentCaptured=False,checkpoints=self.rows)))
    def test_inventory(self):
        self.assertEqual(verify_case(self.root,"unsigned",65)["checkpointCount"],3)
    def test_missing_blob(self):
        (self.root/"unsigned-vm-64-heap.bin").unlink()
        with self.assertRaises(ValueError): verify_case(self.root,"unsigned",65)
    def test_missing_register(self):
        self.rows[1]["registers"].pop();self.save()
        with self.assertRaises(ValueError): verify_case(self.root,"unsigned",65)
    def test_missing_input_metadata(self):
        del self.rows[1]["input"][0]["hostBase"];self.save()
        with self.assertRaises(ValueError): verify_case(self.root,"unsigned",65)
    def test_summary_disagreement(self):
        self.rows[1]["pc"]+=1;self.save()
        with self.assertRaises(ValueError): verify_case(self.root,"unsigned",65)
    def test_missing_checkpoint(self):
        self.rows.pop(1);self.save()
        with self.assertRaises(ValueError): verify_case(self.root,"unsigned",65)
