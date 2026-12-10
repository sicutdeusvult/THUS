"""Fail closed unless two independent clean local Farm builds match every byte.
No executable normalization, stripping, signatures or mainnet claims."""
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

ELF = "thus_farm_sbf_candidate.so"
ROOT = "/tmp/thus-farm-repro-v1"
LIMIT = 64 * 1024 * 1024
FIXED_FILES = ("INPUTS.sha256", "toolchain-archive.json", "vendor.json",
               "rust-version.txt", "cargo-version.txt", "cargo-tree.txt")

def require(ok, msg):
    if not ok:
        raise ValueError(msg)

def digest(b):
    return hashlib.sha256(b).hexdigest()

def read(root, name):
    p = root / name
    require(p.is_file() and not p.is_symlink() and 0 < p.stat().st_size <= LIMIT,
            "missing or invalid evidence: " + name)
    return p.read_bytes()

def candidate(root, replica, head, run, attempt, manifest, pin):
    require(read(root, "source-head.txt").decode().strip() == head, "source head mismatch")
    context = json.loads(read(root, "build-context.json"))
    for k,v in {"replica":replica, "sourceHead":head, "runId":run, "runAttempt":attempt,
                "buildRoot":ROOT, "sourceDateEpoch":"0", "timezone":"UTC",
                "inputManifestSha256":digest(manifest), "runnerOS":"Linux",
                "runnerArch":"X64"}.items():
        require(context.get(k)==v,"build context mismatch: "+k)
    require(read(root,"INPUTS.sha256")==manifest,"input manifest mismatch")
    tool = json.loads(read(root,"toolchain-archive.json"))
    for k,v in {"release":pin["release"],"releaseCommit":pin["releaseCommit"],
                "archiveSha256":pin["sha256"],"archiveBytes":pin["bytes"],
                "sources":pin["sources"],"target":pin["target"]}.items():
        require(tool.get(k)==v,"toolchain evidence mismatch: "+k)
    elf = read(root,ELF)
    meta = json.loads(read(root, "thus_farm_sbf_candidate.json"))
    require(meta.get("bytes")==len(elf) and meta.get("sha256")==digest(elf),
            "candidate ELF identity mismatch")
    require(len(elf)>=64 and elf[:16]==b"\x7fELF\x02\x01\x01"+bytes(9),
            "invalid ELF identification")
    require(struct.unpack_from("<HHI",elf,16)==(pin["elfType"],pin["elfMachine"],1)
            and struct.unpack_from("<I",elf,48)[0]==pin["sbpfVersion"]
            and struct.unpack_from("<H",elf,52)[0]==64,
            "invalid ELF type, architecture, version or header size")
    return elf,context

def compare(a,b,head,run,attempt,manifest,pin):
    require(re.fullmatch(r"[a-f0-9]{40}",head) is not None,"invalid source head")
    require(run.isdecimal() and attempt.isdecimal(),"invalid workflow identity")
    ea,ca=candidate(a,"a",head,run,attempt,manifest,pin)
    eb,cb=candidate(b,"b",head,run,attempt,manifest,pin)
    # Check both complete binaries before publishing any success record.
    if ea!=eb:
        differing=sum(x!=y for x,y in zip(ea,eb))+abs(len(ea)-len(eb))
        raise ValueError(f"ELF bytes differ: A={len(ea)} {digest(ea)}, B={len(eb)} {digest(eb)}; differing byte positions={differing}")
    for name in FIXED_FILES:
        require(read(a,name)==read(b,name),"build input/graph evidence differs: "+name)
    return {"scope":"unsigned exact-head local Farm reproducibility; two clean builds on hosted runners",
            "sourceHead":head,"runId":run,"runAttempt":attempt,
            "inputManifestSha256":digest(manifest),"elfSha256":digest(ea),
            "elfBytes":len(ea),"byteIdentical":True,"replicas":[ca,cb],
            "toolchainArchiveSha256":pin["sha256"],"normalizationApplied":False,
            "signedAttestationVerified":False,"mainnetDeploymentApproved":False}

def main():
    a,b,source,out=map(Path,sys.argv[1:5])
    head,run,attempt=sys.argv[5:8]
    require(not out.exists(),"fresh report required")
    report=compare(a,b,head,run,attempt,read(source,"INPUTS.sha256"),
        json.loads(read(source/"research/farm-sbf/preflight","toolchain-pin.json")))
    out.write_text(json.dumps(report,indent=2,sort_keys=True)+"\n")
    print("Two independent Farm SBF builds matched every byte:",report["elfBytes"],report["elfSha256"])
if __name__=="__main__":main()
