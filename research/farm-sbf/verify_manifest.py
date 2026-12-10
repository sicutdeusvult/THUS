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
    del expected["solana-sysvar"]  # modular adapter uses direct checked syscalls
    expected[SYSCALL] = {"version":"=2.3.0","default-features":False}
    require(new_manifest["dependencies"] == expected, "unreviewed SDK manifest change")
    require(set(new_manifest) == {"package","lib","features","dependencies","profile"}, "unexpected manifest table")
    a,b=packages(old_lock),packages(new_lock)
    old_root,new_root=a.pop(OLD),b.pop(NEW)
    require(len(a)==82, "screened baseline graph changed")
    root=dict(old_root,name=NEW[0])
    root["dependencies"]=sorted([d for d in old_root["dependencies"] if d!="solana-sysvar"]+[SYSCALL])
    require(new_root==root, "unexpected local dependency edge")
    # The removed sysvar crate was the sole activator of solana-hash's
    # optional bytemuck feature in the prior resolved metadata. Removing
    # that feature removes exactly these two optional dependency edges.
    # No other retained dependency record may change.
    hash_key=("solana-hash","2.3.0")
    original_hash=a[hash_key]
    optional_edges={"bytemuck","bytemuck_derive"}
    require(optional_edges <= set(original_hash["dependencies"]), "baseline feature edges differ")
    reduced=dict(a)
    reduced[hash_key]=dict(original_hash,dependencies=[
        d for d in original_hash["dependencies"] if d not in optional_edges])
    reachable=set()
    todo=list(root["dependencies"])
    while todo:
        d=todo.pop()
        parts=d.split()
        require(len(parts) in (1,2), "unexpected dependency syntax")
        matches=[k for k in a if k[0]==parts[0] and (len(parts)==1 or k[1]==parts[1])]
        require(len(matches)==1, "unresolved or ambiguous dependency "+d)
        k=matches[0]
        if k not in reachable:
            reachable.add(k)
            todo.extend(reduced[k].get("dependencies",[]))
    require(len(reachable)==64 and b=={k:reduced[k] for k in reachable},
            "candidate is not the exact reachable screened subgraph")
    require(("solana-sysvar","2.2.1") not in b, "unused dependency still reachable")
    require((SYSCALL,"2.3.0") in b, "missing screened syscall crate")
    return {"registryPackages":len(b),"retainedVersionsAndChecksumsIdentical":True,
            "onlyRetainedRecordChange":"solana-hash 2.3.0: remove optional bytemuck and bytemuck_derive edges",
            "removedRootDependency":"solana-sysvar 2.2.1",
            "removedRegistryPackages":sorted(" ".join(k) for k in set(a)-set(b)),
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
