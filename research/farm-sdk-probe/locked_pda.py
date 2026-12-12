"""Exact lock and static PDA source inspection only. No SDK code execution."""
import argparse
import io
import json
from pathlib import Path
import tarfile
import tomllib
from sdk_inventory import get, inspect_archive, require, sha
from probe import candidate_graph

MANIFEST_SHA = "c0251abf15fdac4cb7c1e5d594184e36088ef155676c33ea70c6d8ca37f1b11a"
LOCK_SHA = "bae3cc83ef5b0f449ca3d13815b239bbc6c73ad0288cee4741122da16cfa2c49"
PUBKEY_SHA = "40db1ff5a0f8aea2c158d78ab5f2cf897848964251d1df42fef78efd3c85b863"
PUBKEY_SOURCE = "solana-pubkey-2.2.1/src/lib.rs"

def check_lock(root):
    manifest = (root / "Cargo.toml").read_bytes()
    lock = (root / "Cargo.lock").read_bytes()
    require(sha(manifest) == MANIFEST_SHA, "modular manifest changed; fresh review required")
    require(sha(lock) == LOCK_SHA, "modular lock changed; fresh review required")
    packages, _ = candidate_graph(tomllib.loads(lock.decode()))
    require(len(packages) == 82, "unexpected registry count")
    require(not any(p["name"] == "curve25519-dalek" for p in packages),
            "reintroduced curve dependency")
    pk = next(p for p in packages if p["name"] == "solana-pubkey")
    require(pk["version"] == "2.2.1" and pk["checksum"] == PUBKEY_SHA, "pubkey pin changed")
    print("Exact screened graph: 82 registry packages; manifest and lock SHA-256 matched.")
    return pk

def source_facts(source):
    cfg = '#[cfg(target_os = "solana")]'
    feature_cfg = '#[cfg(any(target_os = "solana", feature = "curve25519"))]'
    def function(name):
        start = source.index("pub fn " + name)
        end = source.index("\n    }", start)
        return source[start:end]
    for name, call in (("try_find_program_address", "sol_try_find_program_address"),
                       ("create_program_address", "sol_create_program_address")):
        body = function(name)
        start = source.index("pub fn " + name)
        require(feature_cfg in source[max(0,start-200):start], name + " feature guard changed")
        require(cfg in body and "crate::syscalls::" + call in body.split(cfg,1)[1],
                name + " SBF path changed")
    curve = source.split("pub fn bytes_are_curve_point", 1)[1].split("\nimpl Pubkey", 1)[0]
    require(cfg in curve and "unimplemented!()" in curve.split(cfg,1)[1],
            "on-curve target behavior differs; re-review")
    require("bytes_are_curve_point(self)" in function("is_on_curve"),
            "is_on_curve path differs; re-review")
    return {"canonicalFindUsesRuntimeSyscall": True,
            "createUsesRuntimeSyscall": True,
            "hostCurveFeatureNotRequiredForSbfPda": True,
            "isOnCurvePanicsOnSbf": True,
            "runtimeOwnerCurveCheckResolved": False,
            "actualSbfExecutionVerified": False}

def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check-lock", type=Path)
    group.add_argument("--source-review", nargs=2, type=Path)
    args = parser.parse_args()
    if args.check_lock is not None:
        check_lock(args.check_lock)
        return
    root, output = args.source_review
    p = check_lock(root)
    archive = get("https://static.crates.io/crates/solana-pubkey/solana-pubkey-2.2.1.crate")
    inspect_archive(archive, p)
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as t:
        member = t.getmember(PUBKEY_SOURCE)
        require(member.isfile() and member.size <= 1024*1024, "unexpected pubkey source")
        data = t.extractfile(member).read()
    report = {"scope": "static source inspection, unsigned; not runtime verification",
              "archiveSha256": sha(archive), "sourcePath": PUBKEY_SOURCE,
              "sourceSha256": sha(data), **source_facts(data.decode("utf-8"))}
    output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report))
    print("Migration blocker: replace the SBF is_on_curve panic with a reviewed runtime check, not an omitted owner check.")

if __name__ == "__main__":
    main()
