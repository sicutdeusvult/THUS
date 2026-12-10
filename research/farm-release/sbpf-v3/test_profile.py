"""Run against the exact staged inputs on the prepare runner."""
import struct
import unittest

import profile_v3 as profile


class TargetTests(unittest.TestCase):
    def test_staged_driver(self):
        root = profile.HERE
        script = profile.driver(root)
        self.assertEqual(script, (root / "offline-build-v3.sh").read_text())
        self.assertEqual(script.count("--target sbpfv3-solana-solana"), 3)
        self.assertIn("offline_vendor.py\" gate", script)
        self.assertIn('source-review-approval.json" "$dir/toolchain-pin.json"', script)
        self.assertIn('target_feature="static-syscalls"', script)
        self.assertIn("-C link-arg=-z -C link-arg=defs", script)
        self.assertEqual(script.count("--locked --offline"), 2)

    def fixture(self):
        data = bytearray(192)
        data[:7] = b"\x7fELF\x02\x01\x01"
        struct.pack_into("<HHIQQQIHHH", data, 16, 3, 247, 1, profile.TEXT, 64, 0, 3, 64, 56, 2)
        for index, flags, addr in [(0, 4, 0), (1, 1, profile.TEXT)]:
            struct.pack_into("<IIQQQQQQ", data, 64 + 56 * index, 1, flags, 176 + 8 * index,
                             addr, addr, 8, 8, 8)
        return data

    def test_structural_layout_only(self):
        profile.check_elf(self.fixture())

    def test_reject_version_machine_and_layout_drift(self):
        for pos, value in [(48, 0), (48, 4), (18, 7), (24, 8), (32, 0), (56, 255),
                           (68, 5), (72, 0), (104, 0), (124, 4), (136, 1)]:
            with self.subTest(offset=pos, value=value), self.assertRaises(ValueError):
                data = self.fixture()
                data[pos] = value
                profile.check_elf(data)
        with self.assertRaises(ValueError):
            profile.check_elf(self.fixture()[:-1])


if __name__ == "__main__":
    unittest.main()
