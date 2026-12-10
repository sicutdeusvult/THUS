import json
import struct
import tempfile
import unittest
from pathlib import Path
from compare_builds import compare,digest,ELF,ROOT,FIXED_FILES

HEAD="a"*40
PIN={"release":"v1.58","releaseCommit":"b"*40,"sha256":"c"*64,"bytes":42,
     "sources":{"rust":"d"*40},"target":"sbpf-solana-solana","elfType":3,"elfMachine":263,"sbpfVersion":0}
MANIFEST=b"abc  ./source-head.txt\n"
def write_json(p,value):p.write_text(json.dumps(value))
def fake_elf():
    b=bytearray(80);b[:16]=b"\x7fELF\x02\x01\x01"+bytes(9)
    struct.pack_into("<HHI",b,16,3,263,1);struct.pack_into("<H",b,52,64)
    return bytes(b)

class ReproTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.a=Path(self.temp.name)/"a";self.b=Path(self.temp.name)/"b"
        for root,replica in ((self.a,"a"),(self.b,"b")):
            root.mkdir()
            for name in FIXED_FILES:(root/name).write_bytes(b"fixture\n")
            (root/"INPUTS.sha256").write_bytes(MANIFEST)
            (root/"source-head.txt").write_text(HEAD+"\n")
            write_json(root/"build-context.json",{"replica":replica,"sourceHead":HEAD,"runId":"100","runAttempt":"1",
                "buildRoot":ROOT,"sourceDateEpoch":"0","timezone":"UTC","inputManifestSha256":digest(MANIFEST),
                "runnerOS":"Linux","runnerArch":"X64"})
            write_json(root/"toolchain-archive.json",{"release":PIN["release"],"releaseCommit":PIN["releaseCommit"],
                "archiveSha256":PIN["sha256"],"archiveBytes":PIN["bytes"],"sources":PIN["sources"],"target":PIN["target"]})
            self.put(root,fake_elf())
    def put(self,root,data):
        (root/ELF).write_bytes(data)
        write_json(root/"thus_farm_sbf_candidate.json",{"bytes":len(data),"sha256":digest(data)})
    def check(self):return compare(self.a,self.b,HEAD,"100","1",MANIFEST,PIN)
    def test_exact(self):self.assertTrue(self.check()["byteIdentical"])
    def test_changed_byte_even_with_valid_hash(self):
        b=bytearray(fake_elf());b[-1]=1;self.put(self.b,bytes(b))
        with self.assertRaisesRegex(ValueError,"ELF bytes differ"):self.check()
    def test_bad_digest(self):
        (self.b/ELF).write_bytes(fake_elf()+b"x")
        with self.assertRaisesRegex(ValueError,"identity mismatch"):self.check()
    def test_wrong_head(self):
        (self.b/"source-head.txt").write_text("f"*40)
        with self.assertRaisesRegex(ValueError,"head mismatch"):self.check()
    def test_same_replica(self):
        p=self.b/"build-context.json";v=json.loads(p.read_text());v["replica"]="a";write_json(p,v)
        with self.assertRaisesRegex(ValueError,"replica"):self.check()
    def test_wrong_attempt(self):
        p=self.b/"build-context.json";v=json.loads(p.read_text());v["runAttempt"]="2";write_json(p,v)
        with self.assertRaisesRegex(ValueError,"runAttempt"):self.check()
    def test_different_input_manifest(self):
        (self.b/"INPUTS.sha256").write_bytes(b"other")
        with self.assertRaisesRegex(ValueError,"manifest"):self.check()
    def test_wrong_elf_flags(self):
        b=bytearray(fake_elf());struct.pack_into("<I",b,48,3);self.put(self.b,bytes(b))
        with self.assertRaisesRegex(ValueError,"architecture"):self.check()
    def test_different_graph(self):
        (self.b/"cargo-tree.txt").write_bytes(b"other")
        with self.assertRaisesRegex(ValueError,"graph evidence differs"):self.check()
    def test_missing_elf(self):
        (self.b/ELF).unlink()
        with self.assertRaisesRegex(ValueError,"missing"):self.check()
