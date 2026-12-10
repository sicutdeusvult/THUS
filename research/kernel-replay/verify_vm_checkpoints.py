"""Validate native VM checkpoint candidate shape and inventory.
Not a proof of reachability, host context equality, or ELF loading."""
import hashlib
import json
from pathlib import Path
import sys

U64 = (1 << 64) - 1
CASES = {"unsigned": 1013, "authorized": 8966}

def need(ok, msg):
    if not ok:
        raise ValueError(msg)

def integer(n, low=0, high=U64):
    need(type(n) is int and low <= n <= high, "integer out of bounds")
    return n

def read_blob(root, name, size, inventory):
    integer(size, 0, 8 * 1024 * 1024)
    p = root / name
    need(p.is_file() and p.stat().st_size == size, f"missing or wrong-size blob: {name}")
    data = p.read_bytes()
    need(len(data) == size, f"blob size changed: {name}")
    inventory[name] = hashlib.sha256(data).hexdigest()
    return data

def verify_case(root, label, attempts):
    native = json.loads((root / (label + "-native-checkpoints.json")).read_text())
    vm = json.loads((root / (label + "-vm-checkpoints.json")).read_text())
    need(vm["schema"] == "thus-native-vm-checkpoints-v1" and vm["case"] == label
         and vm["kernelChecked"] is False and vm["hostEnvironmentCaptured"] is False,
         "unexpected checkpoint scope")
    need(native["case"] == label and native["stepAttempts"] == attempts
         and native["expectedOutcomeMatched"] is True and native["kernelChecked"] is False,
         "native trace identity mismatch")
    expected = [0] + list(range(64, attempts, 64)) + [attempts]
    rows = vm["checkpoints"]
    need([r["stepAttempts"] for r in rows] == expected, "missing or extra VM checkpoints")
    need(len(native["checkpoints"]) == len(rows), "summary count mismatch")
    inventory = {}
    rodata_size = rows[0]["rodataBytes"]
    read_blob(root, label + "-vm-rodata.bin", rodata_size, inventory)
    prev = None
    for r, summary in zip(rows, native["checkpoints"]):
        need(set(r) == {"stepAttempts","pc","computeLeft","registers","frames","resizeDelta",
                       "rodataBytes","stackBytes","heapBytes","input"}, "VM fields differ")
        n = integer(r["stepAttempts"])
        need(summary == {k:r[k] for k in ("stepAttempts","pc","computeLeft")},
             "checkpoint summary mismatch")
        integer(r["pc"]); meter = integer(r["computeLeft"], 0, 200000)
        need(prev is None or meter < prev, "nondecreasing meter")
        prev = meter
        need(len(r["registers"]) == 16, "register count")
        for value in r["registers"]: integer(value)
        need(len(r["frames"]) <= 64, "frame count")
        for f in r["frames"]:
            need(len(f) == 6, "frame shape")
            for value in f: integer(value)
        integer(r["resizeDelta"], -U64, U64)
        need(r["rodataBytes"] == rodata_size, "rodata size drift")
        stem = f"{label}-vm-{n}"
        need(r["stackBytes"] == 262144, "unexpected stack size")
        stack = read_blob(root, stem+"-stack.bin", r["stackBytes"], inventory)
        heap = read_blob(root, stem+"-heap.bin", r["heapBytes"], inventory)
        if n == 0:
            need(not any(stack) and not any(heap) and not r["frames"], "initial VM memory/frames differ")
        need(len(r["input"]) <= 128, "input region count")
        for i, region in enumerate(r["input"]):
            need(set(region) == {"vaddrOffset","addressSpaceReserved","writable","hostBase","bytes"},
                 "input metadata fields differ")
            integer(region["vaddrOffset"]); integer(region["addressSpaceReserved"])
            integer(region["hostBase"]); need(type(region["writable"]) is bool, "writable flag")
            read_blob(root, stem+f"-input-{i}.bin", region["bytes"], inventory)
    need(set(p.name for p in root.glob(label+"-vm-*.bin")) == set(inventory),
         "unindexed VM blob")
    return {"case": label, "checkpointCount":len(rows), "files":inventory,
            "metadataSha256":hashlib.sha256((root/(label+"-vm-checkpoints.json")).read_bytes()).hexdigest(),
            "kernelChecked":False,"hostEnvironmentCaptured":False}

def main():
    root = Path(sys.argv[1])
    results = [verify_case(root, label, n) for label,n in CASES.items()]
    (root/"native-vm-inventory.json").write_text(json.dumps({
        "scope":"unsigned complete VM candidates; host context and kernel reachability not established",
        "cases":results},sort_keys=True,indent=2)+"\n")
    print("Native VM checkpoint inventory:", [(r["case"],r["checkpointCount"]) for r in results])
if __name__ == "__main__":
    main()
