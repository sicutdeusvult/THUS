"""Inspect and join native host/VM candidate inventories. No proof claim."""
import hashlib
import json
from pathlib import Path
import struct
import sys
from verify_vm_checkpoints import CASES, U64, integer, need, verify_case

def fields(obj, names):
    need(type(obj) is dict and set(obj) == set(names.split()), "host field mismatch")

def boolean(b):
    need(type(b) is bool, "boolean expected")

def blob(v, size=None):
    need(type(v) is list and len(v) <= 8*1024*1024, "invalid bytes")
    if size is not None: need(len(v) == size, "byte length differs")
    for x in v: integer(x, 0, 255)
    return bytes(v)

def seq(v, n=None):
    need(type(v) is list and (n is None or len(v) == n), "array shape")

def instruction(v, count):
    fields(v,"programIdx data accounts")
    integer(v["programIdx"],0,count-1); blob(v["data"])
    seq(v["accounts"])
    for a in v["accounts"]:
        seq(a,4); integer(a[0],0,count-1); integer(a[1]); boolean(a[2]);boolean(a[3])

def sysvars(v):
    fields(v,"clock rent epochRewards epochSchedule slotHashes stakeHistory lastRestartSlot recentBlockhashes")
    for k in ("epochSchedule","slotHashes","stakeHistory","lastRestartSlot","recentBlockhashes"):
        need(v[k] is None,"unexpected sysvar")
    for k in ("clock","rent","epochRewards"): fields(v[k],"data value")
    c=v["clock"]["value"];seq(c,5)
    for i,x in enumerate(c): integer(x,-(1<<63) if i in (1,4) else 0,(1<<63)-1 if i in (1,4) else U64)
    need(blob(v["clock"]["data"],40)==struct.pack("<QqQQq",*c),"clock value/bytes mismatch")
    r=v["rent"]["value"];seq(r,3);integer(r[0]);integer(r[1]);integer(r[2],0,255)
    need(blob(v["rent"]["data"],17)==struct.pack("<QQB",*r),"rent value/bytes mismatch")
    e=v["epochRewards"]["value"];seq(e,7)
    for i in (0,1,4,5):integer(e[i])
    integer(e[3],0,(1<<128)-1);boolean(e[6])
    raw=struct.pack("<QQ",*e[:2])+blob(e[2],32)+e[3].to_bytes(16,"little")+struct.pack("<QQB",*e[4:])
    need(blob(v["epochRewards"]["data"],81)==raw,"epoch rewards value/bytes mismatch")

def verify_host(v,label,attempt,last):
    fields(v,"schema case stepAttempts terminal kernelChecked features txn instr isDeprecated heapSz sysvars accMetas regions epochStakes")
    need(v["schema"]=="thus-native-host-v1" and v["case"]==label and v["stepAttempts"]==attempt
         and v["terminal"] is last and v["kernelChecked"] is False,"host checkpoint identity")
    need(v["isDeprecated"] is False and v["epochStakes"]=="unavailable","fixture context differs")
    integer(v["heapSz"])
    seq(v["features"],313)
    for f in v["features"]:
        seq(f,3);integer(f[0]);boolean(f[1]);integer(f[2])
    need(len({f[0] for f in v["features"]})==313 and sum(f[1] for f in v["features"])==253,"feature table differs")
    sysvars(v["sysvars"])
    t=v["txn"];fields(t,"keys accounts resizeDelta returnData stack trace currentIdx txnInstrData")
    seq(t["keys"],3);seq(t["accounts"],3)
    for k in t["keys"]:blob(k,32)
    for a in t["accounts"]:
        fields(a,"lamports owner executable data");integer(a["lamports"]);blob(a["owner"],32);boolean(a["executable"]);blob(a["data"])
    integer(t["resizeDelta"],-U64,U64)
    fields(t["returnData"],"programId data");blob(t["returnData"]["programId"],32);blob(t["returnData"]["data"])
    seq(t["stack"]);seq(t["trace"])
    need(len(t["stack"])<=5 and len(t["trace"])<=64,"instruction stack/trace bounds")
    for f in t["stack"]:
        fields(f,"instr startLamports");instruction(f["instr"],3);integer(f["startLamports"])
    for f in t["trace"]:
        fields(f,"instr stackHeight");instruction(f["instr"],3);integer(f["stackHeight"],1,5)
    integer(t["currentIdx"],0,0);seq(t["txnInstrData"],1);blob(t["txnInstrData"][0])
    instruction(v["instr"],3)
    need(v["instr"]["data"]==t["txnInstrData"][0],"instruction bytes differ")
    seq(v["accMetas"],len(v["instr"]["accounts"]))
    for a in v["accMetas"]:
        seq(a,7)
        for x in a[:6]:integer(x)
        if a[6] is not None:integer(a[6])
    seq(v["regions"])
    for r in v["regions"]:
        seq(r,7)
        for i in (0,1,2,4):integer(r[i])
        boolean(r[3]);boolean(r[6])
        if r[5] is not None:integer(r[5])
    return v

def verify_case_host(root,label,attempts):
    vm=verify_case(root,label,attempts)
    expected=[0]+list(range(64,attempts,64))+[attempts]
    files={}
    initial=None
    for attempt in expected:
        name=f"{label}-host-{attempt}.json"
        p=root/name
        need(p.is_file() and p.stat().st_size<=32*1024*1024,"host checkpoint missing or too large")
        raw=p.read_bytes()
        v=verify_host(json.loads(raw),label,attempt,attempt==attempts)
        stable={k:v[k] for k in ("features","sysvars","instr","isDeprecated","epochStakes")}
        if initial is None:initial=stable
        need(stable==initial,"unexpected immutable host context change")
        files[name]=hashlib.sha256(raw).hexdigest()
    need(set(p.name for p in root.glob(label+"-host-*.json"))==set(files),"unindexed host checkpoint")
    return {"case":label,"checkpointCount":len(expected),"hostFiles":files,"vmInventory":vm,
            "kernelChecked":False,"terminalVmStatus":"ok (native exporter required success)"}

def main():
    root=Path(sys.argv[1])
    results=[verify_case_host(root,k,n) for k,n in CASES.items()]
    (root/"native-host-inventory.json").write_text(json.dumps({
        "scope":"unsigned paired VM and host candidates; no kernel reachability or equality proof",
        "cases":results},sort_keys=True,indent=2)+"\n")
    print("Native paired VM/host checkpoint inventory:",[(r["case"],r["checkpointCount"]) for r in results])
if __name__=="__main__":main()
