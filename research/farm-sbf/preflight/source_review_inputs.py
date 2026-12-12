"""Materialize exact dependency review inputs, without running any crate code.
All 82 registry archives remain subject to the all-version advisory gate."""
import concurrent.futures
import io
import json
from pathlib import Path
import sys
import tarfile
import tomllib
from locked_pda import check_lock
from probe import candidate_graph
from sdk_advisories import lookup
from sdk_inventory import get,index_path,inspect_archive,require,sha

def capture(p,dest):
    n,v=p["name"],p["version"]
    index=[x for x in map(json.loads,get("https://index.crates.io/"+index_path(n)).splitlines()) if x["vers"]==v]
    require(len(index)==1 and index[0]["name"]==n and index[0]["cksum"]==p["checksum"] and index[0].get("yanked") is False,
            "registry identity changed: "+n)
    raw=get(f"https://static.crates.io/crates/{n}/{n}-{v}.crate")
    item=inspect_archive(raw,p)
    name=f"{n}-{v}"
    archive=dest/"archives"/(name+".crate")
    archive.write_bytes(raw)
    sources={}
    with tarfile.open(fileobj=io.BytesIO(raw),mode="r:gz") as t:
        for m in t:
            if not m.isfile():continue
            f=t.extractfile(m)
            data=f.read()
            require(len(data)==m.size,"truncated source file")
            sources[m.name]={"bytes":len(data),"sha256":sha(data)}
    item["fileInventory"]=sources
    item["reviewArchive"]="archives/"+archive.name
    item["sourceReviewed"]=False
    item["licenseReviewed"]=False
    return item

def main():
    root,dest=map(Path,sys.argv[1:])
    check_lock(root)
    packages,_=candidate_graph(tomllib.loads((root/"Cargo.lock").read_text()))
    require(len(packages)==82,"unexpected package count")
    keys=[(p["name"],p["version"]) for p in packages]
    screen=[]
    for i in range(0,len(keys),40):screen.extend(lookup(keys[i:i+40]))
    require(len(screen)==len(keys),"incomplete advisory screen")
    require([(x["name"],x["version"]) for x in screen]==keys,"advisory response order/identity differs")
    dest.mkdir()
    (dest/"advisories.json").write_text(json.dumps(screen,indent=2,sort_keys=True)+"\n")
    hits=[p for p in screen if p["advisoryIds"]]
    require(not hits,"advisory hits block dependency review candidate")
    (dest/"archives").mkdir()
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        inventory=list(pool.map(lambda p:capture(p,dest),packages))
    report={"scope":"unsigned exact source review inputs, not an approved source audit",
        "probeLockSha256":sha((root/"Cargo.lock").read_bytes()),
        "packages":inventory,"registryPackages":len(inventory),
        "buildScripts":[f'{p["name"]} {p["version"]}' for p in inventory if p["buildScript"]],
        "procMacros":[f'{p["name"]} {p["version"]}' for p in inventory if p["procMacro"]],
        "dependencyCodeExecuted":False,"sourceReviewComplete":False,"licenseReviewComplete":False}
    (dest/"SOURCE-REVIEW.json").write_text(json.dumps(report,indent=2,sort_keys=True)+"\n")
    print("Exact source review archives:",len(inventory),"build scripts:",len(report["buildScripts"]),"proc macros:",len(report["procMacros"]))
    print("No dependency code executed; manual source/license review remains mandatory.")
if __name__=="__main__":main()
