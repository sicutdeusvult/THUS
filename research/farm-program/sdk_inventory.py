"""Static review of one exact Farm SDK resolution; never execute crate code.

Only stdlib, HTTPS registry metadata and in-memory tar inspection. A successful
report establishes archive/metadata identity, not licensing approval, source
security review, compiler compatibility, or authorization to compile/deploy.
"""
import argparse
import concurrent.futures
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import tomllib
import urllib.request
from urllib.parse import urlparse

RUN = 48458529106
ARTIFACT = 16360328169
HEAD = "24768b59a36e1658c5bf93cb667b557ecdd6f8e8"
ZIP_SHA = "54fac9524159ae3e96499467ecb03c1a8a4e8213e4609f9618da1feaf353fdc7"
PIN = {
    "Cargo.toml": "154584d61b348d4ba5ce122c9a7a3366c792d787c9d8bb6278e50cb34726d531",
    "Cargo.lock": "3e7f32ace8aeaf8711f6dd75da34385cb38966b68da5764aa889fad8d38e5e23",
    "manifest-metadata.json": "68a087685daa046e06b086199253ead03fef8c2596f7d99cacbb6c4b79e52ce8",
}
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
ROOT = ("thus-farm-local-candidate", "0.1.0")
SDK = ("solana-program", "2.2.1")
SDK_SHA = "586469467e93ceb79048f8d8e3a619bf61d05396ee7de95cb40280301a589d05"
HOST_RUST = (1, 85, 1)
MAX_DOWNLOAD = 32 * 1024 * 1024
MAX_EXPANDED = 128 * 1024 * 1024


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def graph(lock):
    require(lock.get("version") == 4, "unexpected lock format")
    packages = {}
    for p in lock["package"]:
        key = (p["name"], p["version"])
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", key[0]) and
                re.fullmatch(r"[0-9A-Za-z.+-]+", key[1]), "unsafe package identity")
        require(key not in packages, f"duplicate package {key}")
        if key == ROOT:
            require("source" not in p and "checksum" not in p, "root is not local")
        else:
            require(p.get("source") == REGISTRY and
                    re.fullmatch(r"[0-9a-f]{64}", p.get("checksum", "")),
                    f"unapproved package source/checksum {key}")
        packages[key] = p
    require(len(packages) == 168, "unexpected package count")
    require(packages[SDK]["checksum"] == SDK_SHA, "SDK checksum mismatch")
    require(packages[ROOT].get("dependencies") == ["solana-program"], "unexpected root dependencies")
    seen = set()
    todo = [ROOT]
    while todo:
        key = todo.pop()
        if key in seen:
            continue
        seen.add(key)
        for d in packages[key].get("dependencies", []):
            parts = d.split()
            require(len(parts) in (1, 2), f"unexpected dependency form {d}")
            match = [k for k in packages if k[0] == parts[0] and
                     (len(parts) == 1 or k[1] == parts[1])]
            require(len(match) == 1, f"unresolved or ambiguous dependency {d}")
            todo.append(match[0])
    require(seen == set(packages), "unreachable lock entries")
    return [p for k, p in sorted(packages.items()) if k != ROOT]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("unexpected registry redirect")


def registry_url(url):
    u = urlparse(url)
    return u.scheme == "https" and u.netloc in (
        "index.crates.io", "static.crates.io") and not u.fragment


def get(url):
    # Check the initial origin and refuse redirects before any second request.
    # No credentials or Cargo/build scripts; keep the bounded response read.
    require(registry_url(url), "unexpected registry URL")
    request = urllib.request.Request(url, headers={
        "User-Agent": "THUS-static-sdk-review/1"})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=30) as response:
        require(response.status == 200 and response.geturl() == url,
                "unexpected registry response")
        data = response.read(MAX_DOWNLOAD + 1)
        require(len(data) <= MAX_DOWNLOAD, "registry response exceeds review budget")
        return data


def index_path(name):
    n = name.lower()
    if len(n) == 1:
        return "1/" + n
    if len(n) == 2:
        return "2/" + n
    if len(n) == 3:
        return "3/" + n[0] + "/" + n
    return n[:2] + "/" + n[2:4] + "/" + n


def inspect_archive(data, p):
    n, v = p["name"], p["version"]
    root = n + "-" + v
    require(sha(data) == p["checksum"], f"archive checksum mismatch {root}")
    manifest = None
    paths = set()
    size = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r|gz") as archive:
        for member in archive:
            parts = PurePosixPath(member.name).parts
            require(parts and parts[0] == root and ".." not in parts and
                    not member.name.startswith("/") and not member.issym() and
                    not member.islnk() and (member.isfile() or member.isdir()),
                    f"unsafe archive member {root}")
            require(member.name not in paths, f"duplicate archive member {root}")
            paths.add(member.name)
            size += member.size
            require(len(paths) <= 20000 and size <= MAX_EXPANDED, f"archive exceeds review budget {root}")
            if member.name == root + "/Cargo.toml":
                require(member.isfile() and member.size <= 1024 * 1024, "invalid manifest")
                manifest = tomllib.loads(archive.extractfile(member).read().decode("utf-8"))
    require(manifest is not None, f"missing manifest {root}")
    m = manifest["package"]
    require(m["name"] == n and m["version"] == v, f"manifest identity mismatch {root}")
    build = m.get("build", None)
    if build is None and root + "/build.rs" in paths:
        build = "build.rs"
    if isinstance(build, str):
        require(root + "/" + build in paths, f"missing declared build script {root}")
    license_file = m.get("license-file")
    if license_file:
        require(root + "/" + license_file in paths, f"missing declared license file {root}")
    require(m.get("license") or license_file, f"missing license declaration {root}")
    lib = manifest.get("lib", {})
    return {
        "name": n, "version": v, "archiveSha256": p["checksum"],
        "archiveBytes": len(data), "expandedBytes": size,
        "license": m.get("license"), "licenseFile": license_file,
        "licensePaths": sorted(x for x in paths if
                               PurePosixPath(x).name.upper().startswith(("LICENSE", "COPYING", "NOTICE"))),
        "edition": str(m.get("edition", "2015")), "rustVersion": m.get("rust-version"),
        "buildScript": build if build else None,
        "procMacro": bool(lib.get("proc-macro") or "proc-macro" in lib.get("crate-type", [])),
        "repository": m.get("repository"),
    }


def review(p):
    n, v = p["name"], p["version"]
    index = get("https://index.crates.io/" + index_path(n))
    matches = [x for x in map(json.loads, index.splitlines()) if x["vers"] == v]
    require(len(matches) == 1, f"registry version missing/duplicate {n} {v}")
    entry = matches[0]
    require(entry["name"] == n and entry["cksum"] == p["checksum"],
            f"registry index checksum mismatch {n} {v}")
    require(entry.get("yanked") is False, f"yanked package requires fresh review {n} {v}")
    item = inspect_archive(get(f"https://static.crates.io/crates/{n}/{n}-{v}.crate"), p)
    item["indexRustVersion"] = entry.get("rust_version")
    item["yanked"] = False
    return item


def greater_than_host(version):
    if version is None:
        return False
    parts = version.split(".")
    require(1 <= len(parts) <= 3 and all(x.isdecimal() for x in parts),
            f"unrecognized rust-version {version}")
    return tuple(int(x) for x in parts + ["0"] * (3 - len(parts))) > HOST_RUST


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("candidate", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    require(sha(args.manifest.read_bytes()) == PIN["Cargo.toml"],
            "current manifest changed: review a new resolution")
    for name, digest in PIN.items():
        require(sha((args.candidate / name).read_bytes()) == digest, f"candidate mismatch {name}")
    packages = graph(tomllib.loads((args.candidate / "Cargo.lock").read_text()))
    # No fresh dependency resolution and no execution of Cargo/build scripts.
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        items = list(pool.map(review, packages))
    high_msrv = [f'{x["name"]} {x["version"]}' for x in items if
                 greater_than_host(x["rustVersion"]) or greater_than_host(x["indexRustVersion"])]
    report = {
        "scope": "static registry identity and manifest inventory only; unsigned",
        "resolutionRun": RUN, "artifactId": ARTIFACT, "resolutionHead": HEAD,
        "observedArtifactZipSha256": ZIP_SHA, "candidateFileSha256": PIN,
        "registryPackageCount": len(items), "packages": items,
        "licenseDeclarations": sorted({x["license"] or "license-file only" for x in items}),
        "declaredRustVersionAboveHost1851": high_msrv,
        "buildScriptPackages": [f'{x["name"]} {x["version"]}' for x in items if x["buildScript"]],
        "procMacroPackages": [f'{x["name"]} {x["version"]}' for x in items if x["procMacro"]],
        "sourceSecurityReviewed": False, "licensesReviewed": False,
        "sbfToolchainVerified": False, "dependencyCodeExecuted": False,
    }
    args.output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"Static inventory: {len(items)} exact registry archives, no yanked versions.")
    for key in ("licenseDeclarations", "declaredRustVersionAboveHost1851",
                "buildScriptPackages", "procMacroPackages"):
        print(key, json.dumps(report[key]))
    print("Inventory only; no SDK compilation or license/security approval.")


if __name__ == "__main__":
    main()
