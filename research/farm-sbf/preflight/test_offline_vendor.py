import hashlib
import io
import tarfile
import unittest
from offline_vendor import crate_files,safe_relative

def fake(entries):
    b=io.BytesIO()
    with tarfile.open(fileobj=b,mode="w:gz") as t:
        for path,data in entries:
            m=tarfile.TarInfo(path);m.size=len(data);t.addfile(m,io.BytesIO(data))
    raw=b.getvalue()
    p={"name":"sample","version":"1.0.0","archiveBytes":len(raw),
       "archiveSha256":hashlib.sha256(raw).hexdigest(),
       "fileInventory":{path:{"bytes":len(data),"sha256":hashlib.sha256(data).hexdigest()} for path,data in entries}}
    return raw,p

class VendorTests(unittest.TestCase):
    def setUp(self):
        self.entries=[("sample-1.0.0/Cargo.toml",b'[package]\nname="sample"\nversion="1.0.0"\n'),("sample-1.0.0/src/lib.rs",b'pub fn f() {}\n')]
    def test_exact(self):
        raw,p=fake(self.entries);self.assertEqual(len(crate_files(raw,p)),2)
    def test_changed_archive(self):
        raw,p=fake(self.entries)
        with self.assertRaises(ValueError):crate_files(raw+b"x",p)
    def test_changed_inventory(self):
        raw,p=fake(self.entries);p["fileInventory"][self.entries[1][0]]["sha256"]="0"*64
        with self.assertRaises(ValueError):crate_files(raw,p)
    def test_bad_path(self):
        for path in ["../bad","/sample-1.0.0/x","sample-1.0.0/../x","wrong/x"]:
            with self.subTest(path=path),self.assertRaises(ValueError):safe_relative(path,"sample-1.0.0")
    def test_duplicate(self):
        raw,p=fake(self.entries+[self.entries[1]])
        with self.assertRaises(ValueError):crate_files(raw,p)
    def test_checksum_override(self):
        raw,p=fake(self.entries+[("sample-1.0.0/.cargo-checksum.json",b"{}")])
        with self.assertRaises(ValueError):crate_files(raw,p)
