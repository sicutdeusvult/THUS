"""Verify the exact public platform-tools archive before any execution.
No claim of a signed or independently reproduced compiler."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import struct
import sys
import tarfile

def need(ok,msg):
    if not ok: raise ValueError(msg)

def digest(path):
    with path.open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()

def members(tar):
    seen=set()
    total=0
    out=[]
    for m in tar:
        p=PurePosixPath(m.name)
        need(not p.is_absolute() and ".." not in p.parts,"unsafe archive path")
        key=str(p)
        need(key not in seen,"duplicate archive path")
        seen.add(key)
        need(m.isfile() or m.isdir() or m.issym() or m.islnk(),"unsupported archive type")
        total+=m.size
        need(total<=6*1024**3 and len(seen)<=100000,"archive budget exceeded")
        out.append(m)
    return out,seen,total

def source_record(data,expected):
    rows={}
    for line in data.decode("utf-8").splitlines():
        if not line.strip():continue
        sha,url=line.split()
        need(url not in rows,"duplicate toolchain source")
        rows[url]=sha
    need(rows==expected,"toolchain source revision mismatch")
    return rows

def extract(pin,archive,dest,out):
    need(archive.stat().st_size==pin["bytes"],"toolchain archive size mismatch")
    need(digest(archive)==pin["sha256"],"toolchain archive SHA-256 mismatch")
    need(not dest.exists(),"fresh extraction directory required")
    with tarfile.open(archive,"r:bz2") as t:
        all_members,names,total=members(t)
        version=[m for m in all_members if str(PurePosixPath(m.name))=="version.md"]
        need(len(version)==1 and version[0].isfile() and version[0].size<4096,"source record absent")
        sources=source_record(t.extractfile(version[0]).read(),pin["sources"])
        for name in ("rust/bin/rustc","rust/bin/cargo"):
            need(name in names,"compiler executable absent")
        need(any(n.startswith("rust/lib/rustlib/"+pin["target"]+"/lib/") and n.endswith(".rlib") for n in names),"target libraries absent")
        dest.mkdir()
        # Python's data filter rejects outside-target links, devices and
        # extraction paths escaping the destination. No code runs here.
        t.extractall(dest,members=all_members,filter="data")
    record={"scope":pin["scope"],"release":pin["release"],"releaseCommit":pin["releaseCommit"],
        "archiveSha256":pin["sha256"],"archiveBytes":pin["bytes"],
        "sources":sources,"target":pin["target"],"files":len(names),"expandedBytes":total,
        "compilerExecuted":False,"signedAttestationVerified":False}
    out.write_text(json.dumps(record,indent=2,sort_keys=True)+"\n")
    print("Exact platform-tools archive SHA-256, size, source record and target libraries matched.")

def elf(path,pin,out):
    b=path.read_bytes()
    need(len(b)>=64 and b[:6]==b"\x7fELF\x02\x01","expected ELF64 little endian")
    etype,machine=struct.unpack_from("<HH",b,16)
    flags=struct.unpack_from("<I",b,48)[0]
    need(etype==3 and machine==247 and flags==pin["sbpfVersion"],"unexpected ELF type/machine/SBPF flags")
    report={"scope":"dependency-free local SBF compiler smoke only; not Farm code or runtime proof",
        "sha256":digest(path),"bytes":len(b),"elfType":etype,"machine":machine,"flags":flags,
        "farmCompiled":False,"runtimeExecuted":False}
    out.write_text(json.dumps(report,indent=2,sort_keys=True)+"\n")
    print("Dependency-free SBFv0 ELF compiled and checked:",report)

if __name__=="__main__":
    mode=sys.argv[1]
    pin=json.loads(Path(sys.argv[2]).read_text())
    if mode=="extract":extract(pin,*map(Path,sys.argv[3:]))
    elif mode=="elf":elf(Path(sys.argv[3]),pin,Path(sys.argv[4]))
    else:raise ValueError("unknown mode")
