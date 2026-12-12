"""Compare a separate modular SDK resolution with the rejected original.
This is metadata and static registry inspection only; no dependency execution.
"""
import argparse
import concurrent.futures
import json
from pathlib import Path
import re
import tomllib
from sdk_inventory import PIN, REGISTRY, graph, require, review, sha, greater_than_host
from sdk_advisories import INVENTORY_SHA, identities, lookup

ROOT = ("thus-farm-sdk-probe", "0.1.0")
DIRECT = frozenset({"solana-account-info", "solana-clock", "solana-cpi",
    "solana-instruction", "solana-program-entrypoint", "solana-program-error",
    "solana-pubkey", "solana-rent", "solana-sysvar"})

def candidate_graph(lock):
    require(lock.get("version") == 4, "unexpected lock format")
    packages = {}
    for p in lock["package"]:
        key = (p["name"], p["version"])
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", key[0]) and
                re.fullmatch(r"[0-9A-Za-z.+-]+", key[1]), "unsafe package identity")
        require(key not in packages, f"duplicate package {key}")
        if key == ROOT:
            require("source" not in p and "checksum" not in p, "root must be local")
        else:
            require(p.get("source") == REGISTRY and
                    re.fullmatch(r"[0-9a-f]{64}", p.get("checksum", "")),
                    f"unapproved package source/checksum {key}")
        packages[key] = p
    require(ROOT in packages, "probe root absent")
    require("solana-program" not in {k[0] for k in packages}, "umbrella SDK reintroduced")
    require(1 < len(packages) <= 500, "unexpected graph size")
    def children(key):
        out = []
        for d in packages[key].get("dependencies", []):
            parts = d.split()
            require(len(parts) in (1, 2), f"unexpected dependency form {d}")
            match = [k for k in packages if k[0] == parts[0] and
                     (len(parts) == 1 or k[1] == parts[1])]
            require(len(match) == 1, f"unresolved or ambiguous dependency {d}")
            out.append(match[0])
        return out
    require(set(children(ROOT)) == {(n, "2.2.1") for n in DIRECT},
            "probe direct versions differ")
    paths = {ROOT: [ROOT]}
    todo = [ROOT]
    for key in todo:
        for dep in children(key):
            if dep not in paths:
                paths[dep] = paths[key] + [dep]
                todo.append(dep)
    require(set(paths) == set(packages), "unreachable package in candidate lock")
    return [packages[k] for k in sorted(packages) if k != ROOT], paths

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("output", type=Path)
    a = parser.parse_args()
    for name, digest in PIN.items():
        require(sha((a.baseline / name).read_bytes()) == digest, f"baseline mismatch {name}")
    inv = (a.baseline / "SDK-INVENTORY.json").read_bytes()
    require(sha(inv) == INVENTORY_SHA, "baseline inventory mismatch")
    old_lock = tomllib.loads((a.baseline / "Cargo.lock").read_text())
    old = set(identities(old_lock, json.loads(inv)))
    lock_bytes = (a.candidate / "Cargo.lock").read_bytes()
    packages, paths = candidate_graph(tomllib.loads(lock_bytes.decode()))
    keys = [(p["name"], p["version"]) for p in packages]
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        inventory = list(pool.map(review, packages))
    observed = []
    for i in range(0, len(keys), 40):
        observed.extend(lookup(keys[i:i+40]))
    require(len(observed) == len(keys), "incomplete advisory screen")
    hits = [dict(p, shortestDependencyPath=paths[(p["name"], p["version"])])
            for p in observed if p["advisoryIds"]]
    report = {
        "scope": "unsigned static modular SDK resolution experiment; not an approved runtime dependency",
        "baselineLockSha256": PIN["Cargo.lock"],
        "manifestSha256": sha((a.candidate / "Cargo.toml").read_bytes()),
        "candidateLockSha256": sha(lock_bytes),
        "baselineRegistryPackages": len(old), "candidateRegistryPackages": len(keys),
        "removedExactVersions": sorted(old - set(keys)), "addedExactVersions": sorted(set(keys) - old),
        "packages": inventory, "advisoryScreen": observed, "advisoryHits": hits,
        "declaredRustVersionAboveHost1851": [f'{p["name"]} {p["version"]}' for p in inventory
            if greater_than_host(p["rustVersion"]) or greater_than_host(p["indexRustVersion"])],
        "dependencyCodeExecuted": False, "sourceSecurityReviewed": False,
        "licensesReviewed": False, "sbfToolchainVerified": False,
        "runtimeManifestChanged": False,
    }
    a.output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"Modular candidate: {len(keys)} registry packages versus {len(old)} original.")
    print("Advisory hits:", json.dumps(hits))
    require(not hits, "modular candidate still has advisory hits; do not compile")

if __name__ == "__main__":
    main()
