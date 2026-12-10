import io
import struct
import tarfile
import tempfile
import unittest
from pathlib import Path
from toolchain import members,source_record,elf

class ToolchainTests(unittest.TestCase):
    def archive(self,names):
        b=io.BytesIO()
        with tarfile.open(fileobj=b,mode="w") as t:
            for n in names:
                m=tarfile.TarInfo(n);m.size=1;t.addfile(m,io.BytesIO(b"x"))
        b.seek(0)
        return tarfile.open(fileobj=b,mode="r:")
    def test_inventory(self):
        with self.archive(["./version.md","./rust/bin/rustc"]) as t:
            _,names,n=members(t)
        self.assertEqual(names,{"version.md","rust/bin/rustc"});self.assertEqual(n,2)
    def test_traversal(self):
        with self.archive(["../outside"]) as t:
            with self.assertRaises(ValueError):members(t)
    def test_duplicate(self):
        with self.archive(["x","./x"]) as t:
            with self.assertRaises(ValueError):members(t)
    def test_source_pins(self):
        self.assertEqual(source_record(b"abc  https://example.invalid/rust.git\n",{"https://example.invalid/rust.git":"abc"}),{"https://example.invalid/rust.git":"abc"})
        with self.assertRaises(ValueError):source_record(b"bad https://example.invalid/rust.git\n",{"https://example.invalid/rust.git":"abc"})
    def test_elf_flags(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"smoke.so";o=Path(d)/"record.json"
            b=bytearray(64);b[:7]=b"\x7fELF\x02\x01\x01";struct.pack_into("<HHI",b,16,3,263,1)
            struct.pack_into("<H",b,52,64)
            pin={"sbpfVersion":0,"elfMachine":263,"elfType":3}
            p.write_bytes(b);elf(p,pin,o)
            for offset,fmt,value in [(48,"<I",3),(18,"<H",247),(18,"<H",62),(16,"<H",2),(20,"<I",0),(52,"<H",0)]:
                bad=bytearray(b);struct.pack_into(fmt,bad,offset,value);p.write_bytes(bad)
                with self.subTest(offset=offset,value=value),self.assertRaises(ValueError):
                    elf(p,pin,o)
