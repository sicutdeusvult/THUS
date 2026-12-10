import hashlib
import io
import tarfile
import unittest
from sdk_inventory import inspect_archive, index_path, greater_than_host

def fixture(name="demo", version="1.0.0", extra=None, license=True):
    out = io.BytesIO()
    root = f"{name}-{version}"
    with tarfile.open(fileobj=out, mode="w:gz") as t:
        b = ('[package]\nname="'+name+'"\nversion="'+version+'"\n'
             + ('license="MIT"\n' if license else '')).encode()
        i = tarfile.TarInfo(root+"/Cargo.toml")
        i.size = len(b)
        t.addfile(i, io.BytesIO(b))
        if extra is not None:
            i = tarfile.TarInfo(extra)
            t.addfile(i, io.BytesIO(b""))
    data = out.getvalue()
    return data, {"name": name, "version": version,
                  "checksum": hashlib.sha256(data).hexdigest()}

class InventoryTests(unittest.TestCase):
    def test_valid(self):
        data, p = fixture(extra="demo-1.0.0/build.rs")
        result = inspect_archive(data, p)
        self.assertEqual(result["license"], "MIT")
        self.assertEqual(result["buildScript"], "build.rs")
    def test_bad_checksum(self):
        data, p = fixture()
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            inspect_archive(data, {**p, "checksum": "0"*64})
    def test_unsafe_path(self):
        data, p = fixture(extra="demo-1.0.0/../escape")
        with self.assertRaisesRegex(ValueError, "unsafe archive"):
            inspect_archive(data, p)
    def test_missing_license(self):
        data, p = fixture(license=False)
        with self.assertRaisesRegex(ValueError, "missing license"):
            inspect_archive(data, p)
    def test_index_and_msrv(self):
        self.assertEqual(index_path("cc"), "2/cc")
        self.assertEqual(index_path("syn"), "3/s/syn")
        self.assertEqual(index_path("solana-program"), "so/la/solana-program")
        self.assertFalse(greater_than_host("1.85"))
        self.assertTrue(greater_than_host("1.86"))

if __name__ == "__main__":
    unittest.main()
