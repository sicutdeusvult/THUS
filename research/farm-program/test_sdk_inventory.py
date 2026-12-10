import hashlib
from email.message import Message
import io
import tarfile
import unittest
from unittest.mock import patch
import urllib.request
from urllib.response import addinfourl
from sdk_inventory import inspect_archive, index_path, greater_than_host, get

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
    def test_registry_rejects_initial_unapproved_urls(self):
        for url in ("http://index.crates.io/a", "https://example.com/a",
                    "https://index.crates.io:444/a", "https://user@index.crates.io/a",
                    "https://index.crates.io/a#fragment"):
            with self.subTest(url=url), patch("urllib.request.build_opener") as opener:
                with self.assertRaisesRegex(ValueError, "unexpected registry URL"):
                    get(url)
                opener.assert_not_called()

    def test_registry_redirect_never_sends_second_request(self):
        origin = "https://index.crates.io/demo"
        for code in (301, 302, 303, 307, 308):
            for target in ("https://127.0.0.1/a", "http://169.254.169.254/a",
                           "https://10.0.0.1/a", "https://example.com/a",
                           "https://index.crates.io:444/a", "/other",
                           "//static.crates.io/a", "https://user@static.crates.io/a"):
                with self.subTest(code=code, target=target):
                    requests = []
                    def respond(req):
                        requests.append(req.full_url)
                        headers = Message()
                        headers["Location"] = target
                        response = addinfourl(io.BytesIO(b""), headers, req.full_url, code)
                        response.msg = "Redirect"
                        return response
                    with patch.object(urllib.request.HTTPSHandler, "https_open",
                                      side_effect=respond):
                        with self.assertRaisesRegex(ValueError, "unexpected registry redirect"):
                            get(origin)
                    self.assertEqual(requests, [origin])

    def test_registry_accepts_direct_approved_response(self):
        for url in ("https://index.crates.io/demo", "https://static.crates.io/demo.crate"):
            response = addinfourl(io.BytesIO(b"ok"), Message(), url, 200)
            response.msg = "OK"
            with patch.object(urllib.request.HTTPSHandler, "https_open",
                              return_value=response) as request:
                self.assertEqual(get(url), b"ok")
                self.assertEqual(request.call_count, 1)

    def test_index_and_msrv(self):
        self.assertEqual(index_path("cc"), "2/cc")
        self.assertEqual(index_path("syn"), "3/s/syn")
        self.assertEqual(index_path("solana-program"), "so/la/solana-program")
        self.assertFalse(greater_than_host("1.85"))
        self.assertTrue(greater_than_host("1.86"))

if __name__ == "__main__":
    unittest.main()
