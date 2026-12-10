"""Prepare the exact screened SDK sources for a genuinely offline Cargo build.
This module checks identity, not the safety of the dependency implementation.
Never run build scripts or macros from this preparation stage.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import tomllib

SOURCE_REPORT_SHA = "8a2000be537ad6901eec8df85c4385f902114cbce0f95da134daddc4b0e182f3"
ADVISORIES_SHA = "fadb124b73884735ac644fd32f9a6bd44f13917703afafc38fd739144a504a2d"
CANDIDATE_LOCK_SHA = "4dfc5455be6ea80530b25cf1771da445b3807f259bc419cd52314efd0452e4f1"
CANDIDATE_MANIFEST_SHA = "ae557fb5991caefd41390e3346f3f2b8d88f7f9f118cb1d10900e64662628d0d"
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"

def need(ok,msg):
    if not ok: raise ValueError(msg)

def sha(b): return hashlib.sha256(b).hexdigest()

def verified_json(path,digest):
    raw=path.read_bytes()
    need(sha(raw)==digest,f"review input changed: {path.name}")
    return json.loads(raw)

def safe_relative(name,root):
    p=PurePosixPath(name)
    need(not p.is_absolute() and ".." not in p.parts and "\\" not in name
         and p.parts and p.parts[0]==root,"unsafe archive path")
    return "/".join(p.parts[1:])

def crate_files(raw,p):
    root=p["name"]+"-"+p["version"]
    need(re.fullmatch(r"[a-zA-Z0-9_-]+-[0-9A-Za-z.+-]+",root),"unsafe crate name")
    need(len(raw)==p["archiveBytes"] and sha(raw)==p["archiveSha256"],"crate bytes changed")
    result={}; seen=set(); total=0
    with tarfile.open(fileobj=io.BytesIO(raw),mode="r:gz") as t:
        for m in t:
            rel=safe_relative(m.name,root)
            need(rel not in seen,"duplicate archive path")
            seen.add(rel)
            need(m.isfile() or m.isdir(),"nonregular archive member")
            if m.isdir():continue
            need(rel and rel!=".cargo-checksum.json","unexpected archive checksum override")
            total+=m.size
            need(total<=128*1024*1024 and len(seen)<=20000,"archive budget exceeded")
            b=t.extractfile(m).read()
            need(len(b)==m.size,"truncated archive member")
            result[rel]=b
    actual={root+"/"+n:{"bytes":len(b),"sha256":sha(b)} for n,b in result.items()}
    need(actual==p["fileInventory"],"per-file inventory changed: "+root)
    manifest=tomllib.loads(result["Cargo.toml"].decode())
    need((manifest["package"]["name"],manifest["package"]["version"])==(p["name"],p["version"]),"crate manifest identity differs")
    return result

def locked(candidate):
    m=(candidate/"Cargo.toml").read_bytes()
    l=(candidate/"Cargo.lock").read_bytes()
    need(sha(m)==CANDIDATE_MANIFEST_SHA and sha(l)==CANDIDATE_LOCK_SHA,
         "SBF candidate changed; new source review required")
    pkgs=tomllib.loads(l.decode())["package"]
    expected={}
    for p in pkgs:
        key=(p["name"],p["version"])
        if key==("thus-farm-sbf-candidate","0.1.0"):continue
        need(p.get("source")==REGISTRY and re.fullmatch(r"[0-9a-f]{64}",p.get("checksum","")),"unapproved source")
        need(key not in expected,"duplicate lock identity")
        expected[key]=p["checksum"]
    need(len(expected)==66 and len(pkgs)==67,"unexpected lock size")
    return expected

def upstream_license(candidate,p,files):
    """Match archive VCS declaration and license text to pinned evidence.
    Text recovery is not legal approval or a source audit."""
    directory=candidate/"license-evidence"
    evidence=json.loads((directory/"upstream.json").read_text())
    key=p["name"]+" "+p["version"]
    item=evidence["packages"].get(key)
    need(item is not None,"missing upstream license evidence "+key)
    vcs=json.loads(files[".cargo_vcs_info.json"])
    need(vcs["git"]["sha1"]==item["revision"] and vcs["path_in_vcs"]==item["cratePath"],
         "archive VCS identity differs "+key)
    need(item["archiveSha256"]==p["archiveSha256"] and item["license"]==p["license"],
         "license package identity differs "+key)
    need(item["licenseFile"] in ("LICENSE-five8.txt","LICENSE-solana-sdk.txt"),
         "unexpected evidence path")
    data=(directory/item["licenseFile"]).read_bytes()
    actual=hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
    need(actual==item["licenseGitBlob"],"license text Git blob differs "+key)
    return {"package":key,"revision":item["revision"],"license":item["license"],
            "licenseSha256":sha(data),"licenseGitBlob":actual,"source":item["repository"]+"/blob/"+item["revision"]+"/LICENSE"}

def prepare(candidate,bundle,dest,report_path):
    expected=locked(candidate)
    source=verified_json(bundle/"SOURCE-REVIEW.json",SOURCE_REPORT_SHA)
    advisories=verified_json(bundle/"advisories.json",ADVISORIES_SHA)
    got={(p["name"],p["version"]):p["archiveSha256"] for p in source["packages"]}
    need(len(got)==len(source["packages"])==82 and all(got.get(k)==v for k,v in expected.items()),
         "retained source inventory differs from lock")
    need({(a["name"],a["version"]) for a in advisories}==set(got)
         and len(advisories)==82 and all(not a["advisoryIds"] for a in advisories),
         "prior advisory evidence incomplete or nonempty")
    need(not dest.exists(),"fresh vendor directory required")
    dest.mkdir(parents=True)
    total=0
    license_missing=[]
    retained_total=0
    license_evidence=[]
    for p in source["packages"]:
        name=p["name"]+"-"+p["version"]
        need(p["reviewArchive"]=="archives/"+name+".crate","archive path differs")
        files=crate_files((bundle/p["reviewArchive"]).read_bytes(),p)
        total+=len(files)
        if (p["name"],p["version"]) not in expected:
            continue
        retained_total+=len(files)
        target=dest/name
        target.mkdir()
        hashes={}
        for path,data in sorted(files.items()):
            out=target/path
            out.parent.mkdir(parents=True,exist_ok=True)
            out.write_bytes(data)
            hashes[path]=sha(data)
        (target/".cargo-checksum.json").write_text(json.dumps({"files":hashes,"package":p["archiveSha256"]},sort_keys=True)+"\n")
        if not p["licensePaths"]:
            license_missing.append(name)
            license_evidence.append(upstream_license(candidate, p, files))
    need(total==2145 and retained_total==1926,"file count differs")
    need(len(license_evidence)==23,"upstream license evidence count differs")
    report={"scope":"offline vendor preparation only; unsigned",
        "sourceReportSha256":SOURCE_REPORT_SHA,"advisoriesSha256":ADVISORIES_SHA,
        "candidateLockSha256":CANDIDATE_LOCK_SHA,"candidateManifestSha256":CANDIDATE_MANIFEST_SHA,
        "registryPackages":66,"verifiedFiles":retained_total,"baselineVerifiedFiles":total,
        "licenseTextAbsentInArchive":license_missing,"upstreamLicenseEvidence":license_evidence,
        "sourceReviewComplete":False,"licenseReviewComplete":False,"dependencyCodeExecuted":False,
        "farmCompiled":False}
    report_path.write_text(json.dumps(report,indent=2,sort_keys=True)+"\n")
    print("Verified offline vendor:",len(expected),"crates;",retained_total,"files; baseline",total,"files.")
    print("Archives missing standalone license/notice paths:",len(license_missing))

def gate(candidate,bundle,receipt,pin):
    expected=locked(candidate)
    source=verified_json(bundle/"SOURCE-REVIEW.json",SOURCE_REPORT_SHA)
    value=json.loads(receipt.read_text())
    need(value.get("scope")=="local-research-compilation-only","unexpected review scope")
    need(value.get("sourceReportSha256")==SOURCE_REPORT_SHA and
         value.get("candidateLockSha256")==CANDIDATE_LOCK_SHA and
         value.get("candidateManifestSha256")==CANDIDATE_MANIFEST_SHA,"review is not bound to exact sources")
    need(value.get("toolchainPinSha256")==sha(pin.read_bytes()),"review is not bound to exact toolchain")
    approvals=value.get("packages",[])
    need(len(approvals)==len(expected),"missing package review entries")
    observed={}
    for a in approvals:
        key=(a["name"],a["version"])
        need(key not in observed,"duplicate package review")
        need(a.get("sourceReviewed") is True and a.get("licenseReviewed") is True and
             isinstance(a.get("sourceNotes"),str) and a["sourceNotes"].strip() and
             isinstance(a.get("licenseNotes"),str) and a["licenseNotes"].strip(),
             "incomplete source/license review: "+str(key))
        observed[key]=a["archiveSha256"]
    need(observed==expected,"review identities differ from lock")
    need(value.get("toolchainReviewed") is True and
         isinstance(value.get("toolchainNotes"),str) and value["toolchainNotes"].strip(),"toolchain review incomplete")
    print("Exact local research review receipt coverage validated (not an independent audit).")

def main():
    parser=argparse.ArgumentParser()
    subs=parser.add_subparsers(dest="command",required=True)
    p=subs.add_parser("prepare")
    for n in ("candidate","bundle","dest","report"):p.add_argument(n,type=Path)
    p=subs.add_parser("gate")
    for n in ("candidate","bundle","receipt","pin"):p.add_argument(n,type=Path)
    a=parser.parse_args()
    if a.command=="prepare":prepare(a.candidate,a.bundle,a.dest,a.report)
    else:gate(a.candidate,a.bundle,a.receipt,a.pin)
if __name__=="__main__":main()
