"""Ensure the local SBF candidate does not change any screened dependency.
Static manifest and lock checks only; no dependency execution."""
import argparse
import json
from pathlib import Path
import tomllib
from locked_pda import check_lock
from sdk_inventory import require, sha

OLD = ("thus-farm-sdk-probe","0.1.0")
NEW = ("thus-farm-sbf-candidate","0.1.0")
SYSCALL = "solana-define-syscall"

def packages(lock):
    require(lock["version"] == 4, "unexpected lock format")
    result = {(p["name"],p["version"]):p for p in lock["package"]}
    require(len(result)==len(lock["package"]), "duplicate package")
    return result

def verify(old_manifest, new_manifest, old_lock, new_lock):
    for key in ("version","edition","rust-version","publish"):
        require(old_manifest["package"][key] == new_manifest["package"][key], "package metadata changed")
    require(new_manifest["package"]["name"] == NEW[0], "unexpected package")
    require(new_manifest["lib"] == {"path":"../farm-program/native-plan.rs","crate-type":["cdylib","lib"]}, "unexpected library")
    require(new_manifest["features"] == {"default":["modular-runtime"],"runtime":[],"modular-runtime":["runtime"]}, "unexpected runtime features")
    require(new_manifest["profile"] == {"release":{"overflow-checks":True}}, "release profile changed")
    expected = dict(old_manifest["dependencies"])
    expected[SYSCALL] = {"version":"=2.3.0","default-features":False}
    require(new_manifest["dependencies"] == expected, "unreviewed SDK manifest change")
    require(set(new_manifest) == {"package","lib","features","dependencies","profile"}, "unexpected manifest table")
    a,b=packages(old_lock),packages(new_lock)
    old_root,new_root=a.pop(OLD),b.pop(NEW)
    require(a==b and len(b)==82, "registry package graph changed")
    root=dict(old_root,name=NEW[0])
    root["dependencies"]=sorted(old_root["dependencies"]+[SYSCALL])
    require(new_root==root, "unexpected local dependency edge")
    require((SYSCALL,"2.3.0") in b, "missing screened syscall crate")
    return {"registryPackages":len(b),"registryGraphIdentical":True,
            "addedRootDependency":SYSCALL+" 2.3.0","sourceCompilationVerified":False}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("baseline",type=Path);parser.add_argument("candidate",type=Path)
    parser.add_argument("output",type=Path)
    a=parser.parse_args()
    check_lock(a.baseline)
    def read(root,name):return tomllib.loads((root/name).read_text())
    facts=verify(read(a.baseline,"Cargo.toml"),read(a.candidate,"Cargo.toml"),
                 read(a.baseline,"Cargo.lock"),read(a.candidate,"Cargo.lock"))
    report={"scope":"unsigned static SBF migration candidate; no compilation",
            "candidateManifestSha256":sha((a.candidate/"Cargo.toml").read_bytes()),
            "candidateLockSha256":sha((a.candidate/"Cargo.lock").read_bytes()),**facts}
    a.output.write_text(json.dumps(report,indent=2,sort_keys=True)+"\n")
    print(json.dumps(report,sort_keys=True))
if __name__=="__main__":main()
