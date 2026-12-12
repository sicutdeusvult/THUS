"""Regression tests for the exact feature-aware locked subgraph."""
import copy
from pathlib import Path
import tomllib
import unittest
from verify_manifest import verify

ROOT=Path(__file__).resolve().parent
BASELINE=ROOT.parent/"farm-sdk-probe"
def read(root,name):
    return tomllib.loads((root/name).read_text())

class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.old_manifest=read(BASELINE,"Cargo.toml")
        self.new_manifest=read(ROOT,"Cargo.toml")
        self.old_lock=read(BASELINE,"Cargo.lock")
        self.new_lock=read(ROOT,"Cargo.lock")
    def check(self):
        return verify(self.old_manifest,self.new_manifest,self.old_lock,self.new_lock)
    def package(self,name):
        return next(p for p in self.new_lock["package"] if p["name"]==name)
    def test_exact_feature_reduction(self):
        result=self.check()
        self.assertEqual(result["registryPackages"],64)
        self.assertEqual(len(result["removedRegistryPackages"]),18)
        self.assertIn("bytemuck 1.25.2",result["removedRegistryPackages"])
        self.assertIn("bytemuck_derive 1.12.1",result["removedRegistryPackages"])
    def test_checksum_change_rejected(self):
        self.package("solana-hash")["checksum"]="0"*64
        with self.assertRaises(ValueError):self.check()
    def test_stale_optional_feature_edges_rejected(self):
        self.package("solana-hash")["dependencies"][:0]=["bytemuck","bytemuck_derive"]
        for p in self.old_lock["package"]:
            if p["name"] in ("bytemuck","bytemuck_derive"):
                self.new_lock["package"].append(copy.deepcopy(p))
        with self.assertRaises(ValueError):self.check()
    def test_unrelated_edge_removal_rejected(self):
        self.package("solana-hash")["dependencies"].remove("five8")
        with self.assertRaises(ValueError):self.check()
    def test_syscall_dependency_removal_rejected(self):
        del self.new_manifest["dependencies"]["solana-define-syscall"]
        with self.assertRaises(ValueError):self.check()
