"""Verify the exact reviewed SBF+host build package set before executing code."""
import json,re,sys
from pathlib import Path
from offline_vendor import need
ROOT="thus-farm-sbf-candidate 0.1.0"

def tree_keys(text):
    result=set()
    for line in text.splitlines():
        if not line.strip():continue
        match=re.fullmatch(r"([A-Za-z0-9_-]+) v([0-9A-Za-z.+-]+)(?: \([^\r\n]*\))*",line.strip())
        need(match is not None,"unexpected Cargo tree output: "+line[:200])
        result.add(match.group(1)+" "+match.group(2))
    need(ROOT in result,"candidate root absent")
    return result-{ROOT}

def check_tree(text,review):
    expected=set(review["expectedBuildPackages"])
    need(len(expected)==31 and expected=={p["name"]+" "+p["version"] for p in review["packages"] if p["executionClass"]!="inactive"},"review scope mismatch")
    actual=tree_keys(text)
    need(actual==expected,"actual target tree differs: extra "+str(sorted(actual-expected))+" missing "+str(sorted(expected-actual)))
    print("Exact reviewed SBF+host target tree:",len(actual),"packages.")

def key(package_id):
    suffix=package_id.rsplit("#",1)[-1]
    if "@" in suffix:
        n,v=suffix.rsplit("@",1)
        return n+" "+v
    # Cargo path package IDs can use only the version after #.
    if package_id.startswith("path+file:") and suffix=="0.1.0" and "farm-sbf" in package_id:
        return ROOT
    raise ValueError("unrecognized Cargo package ID: "+package_id)

def check_messages(text,review):
    built=set();scripts=set();success=False
    for line in text.splitlines():
        if not line.strip():continue
        value=json.loads(line)
        reason=value.get("reason")
        if reason in ("compiler-artifact","build-script-executed"):
            k=key(value["package_id"])
            built.add(k)
            if reason=="build-script-executed":scripts.add(k)
        if reason=="build-finished":
            need(value["success"] is True,"Cargo build failed")
            success=True
    expected=set(review["expectedBuildPackages"])
    need(success and built==expected|{ROOT},"actual compiled packages differ: extra "+str(sorted(built-expected-{ROOT}))+" missing "+str(sorted(expected-built)))
    need(scripts==set(review["expectedBuildScripts"]),"actual build script set differs: "+str(sorted(scripts)))
    print("Actual Cargo compiled package/build-script sets matched:",len(expected),len(scripts))

if __name__=="__main__":
    mode=sys.argv[1]
    review=json.loads(Path(sys.argv[2]).read_text())
    text=Path(sys.argv[3]).read_text()
    if mode=="tree":check_tree(text,review)
    elif mode=="messages":check_messages(text,review)
    else:raise ValueError("unknown mode")
