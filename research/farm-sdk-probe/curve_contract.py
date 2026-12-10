"""Static ABI contract for the proposed SBF owner-curve check; never execute SDK code."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile
import tomllib
import urllib.request
from urllib.parse import urlparse
from locked_pda import check_lock
from sdk_inventory import get, inspect_archive, require, sha

SDK_SHA = "2ae3e2abcf541c8122eafe9a625d4d194b4023c20adde1e251f94e056bb1aee2"
SDK_COMMIT = "8e5e0b87c5c07b5087e8560bdedb0ee6f6a9ce4a"
SDK_FILES = {
    "src/definitions.rs": "0f75edb1333b7a49a86e9d44ad7facb71aa6489a",
    "src/lib.rs": "fe4bf4e3942a5b2ccdd59565924d2077ebbf7f80",
}
RUNTIME_COMMIT = "5defe9361bc9f940d4c29488c7bcd3442e9c9fc5"
RUNTIME_FILES = {
    "programs/bpf_loader/src/syscalls/mod.rs": "e77ecd9599066f313763635172eb136d9d94fc62",
    "curves/curve25519/src/edwards.rs": "69fe8f3186e2e0cfe29c5c8b812c474e99fed07d",
    "curves/curve25519/src/curve_syscall_traits.rs": "547f6c948d7cf0bc3716954b7e592f43b0c2040e",
}
MAX_SOURCE = 2 * 1024 * 1024

def git_blob(data):
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()

def verified_text(data, expected):
    require(len(data) <= MAX_SOURCE and git_blob(data) == expected, "source blob identity mismatch")
    return data.decode("utf-8")

def runtime_file(path, expected):
    url = f"https://raw.githubusercontent.com/anza-xyz/agave/{RUNTIME_COMMIT}/{path}"
    request = urllib.request.Request(url, headers={"User-Agent": "THUS-static-curve-review/1"})
    with urllib.request.urlopen(request, timeout=30) as response:
        require(response.geturl() == url and urlparse(response.geturl()).hostname == "raw.githubusercontent.com",
                "unexpected source redirect")
        raw = response.read(MAX_SOURCE + 1)
    return verified_text(raw, expected), sha(raw)

def compact(text):
    return re.sub(r"\s+", "", text)

def contract(definitions, macros, dispatcher, edwards, traits):
    d, m, r, e, t = map(compact, (definitions, macros, dispatcher, edwards, traits))
    require("define_syscall!(fnsol_curve_validate_point(curve_id:u64,point_addr:*constu8,result:*mutu8)->u64);" in d,
            "three-argument syscall ABI changed")
    require('cfg(target_feature="static-syscalls")' in m and 'extern"C"fn(' in m
            and 'cfg(not(target_feature="static-syscalls"))' in m and 'extern"C"{' in m,
            "syscall macro ABI changed")
    require("pubconstCURVE25519_EDWARDS:u64=0;" in t, "Edwards selector changed")
    require('register_feature_gated_function!(result,curve25519_syscall_enabled,"sol_curve_validate_point",SyscallCurvePointValidation::vm,)?;' in r,
            "feature gate changed")
    require("SyscallCurvePointValidation,fnrust(" in r, "dispatcher absent")
    body = r.split("SyscallCurvePointValidation,fnrust(", 1)[1].split("CURVE25519_RISTRETTO=>", 1)[0]
    require("curve_id:u64,point_addr:u64,_arg3:u64,_arg4:u64,_arg5:u64," in body,
            "runtime argument handling changed")
    require("curve25519_edwards_validate_point_cost;" in body
            and "consume_compute_meter(invoke_context,cost)?;" in body
            and "translate_type::<edwards::PodEdwardsPoint>(" in body,
            "meter or point memory validation changed")
    require("ifedwards::validate_edwards(point){Ok(0)}else{Ok(1)}" in body,
            "return convention changed")
    require("pubstructPodEdwardsPoint(pub[u8;32]);" in e
            and "compressed_edwards_y.decompress().is_some()" in e,
            "Edwards point representation or criterion changed")
    require("solana_define_syscall::definitions::sol_curve_validate_point(CURVE25519_EDWARDS,&point.0as*constu8,&mutvalidate_result,)" in e
            and "result==0" in e, "upstream SBF wrapper convention changed")
    return {
        "selector": 0, "inputBytes": 32, "returnValid": 0, "returnInvalid": 1,
        "thirdArgument": "writable one-byte scratch; runtime argument unused in reviewed handler",
        "featureGate": "curve25519_syscall_enabled",
        "computeMetered": True,
        "criterion": "Edwards decompression, not signature or subgroup verification",
        "sourceContractChecked": True, "actualSbfExecutionVerified": False,
        "runtimeOwnerCurveCheckResolved": False,
    }

def main():
    root, output = map(Path, sys.argv[1:])
    check_lock(root)
    lock = tomllib.loads((root / "Cargo.lock").read_text())
    p = next(p for p in lock["package"] if p["name"] == "solana-define-syscall")
    require(p["version"] == "2.3.0" and p["checksum"] == SDK_SHA, "syscall crate pin changed")
    archive = get("https://static.crates.io/crates/solana-define-syscall/solana-define-syscall-2.3.0.crate")
    inspect_archive(archive, p)
    sdk, hashes = {}, {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as t:
        for path, digest in SDK_FILES.items():
            member = t.getmember("solana-define-syscall-2.3.0/" + path)
            require(member.isfile() and member.size <= MAX_SOURCE, "unexpected SDK source")
            raw = t.extractfile(member).read()
            sdk[path] = verified_text(raw, digest)
            hashes[path] = sha(raw)
    runtime, runtime_hashes = {}, {}
    for path, digest in RUNTIME_FILES.items():
        runtime[path], runtime_hashes[path] = runtime_file(path, digest)
    facts = contract(sdk["src/definitions.rs"], sdk["src/lib.rs"], *runtime.values())
    report = {
        "scope": "static source contract only; unsigned; no SDK compilation or syscall execution",
        "sdkCommit": SDK_COMMIT, "sdkArchiveSha256": sha(archive), "sdkSourceSha256": hashes,
        "runtimeReferenceCommit": RUNTIME_COMMIT, "runtimeSourceSha256": runtime_hashes,
        **facts,
    }
    output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, sort_keys=True))
    print("Owner check still blocked on reviewed dependency edge, SBF toolchain and actual runtime positive/negative tests.")

if __name__ == "__main__":
    main()
