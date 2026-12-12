import json
from pathlib import Path
import unittest
from check_build_graph import check_tree,check_messages,ROOT

REVIEW=json.loads((Path(__file__).parent.parent/"source-review-approval.json").read_text())
def tree():
    return "\n".join(["thus-farm-sbf-candidate v0.1.0 (/tmp/farm-sbf)"]+[x.replace(" "," v",1) for x in REVIEW["expectedBuildPackages"]])
def msgs():
    data=[]
    for p in REVIEW["expectedBuildPackages"]+[ROOT]:
        n,v=p.split()
        data.append({"reason":"compiler-artifact","package_id":"registry+https://github.com/rust-lang/crates.io-index#"+n+"@"+v})
    for p in REVIEW["expectedBuildScripts"]:
        n,v=p.split()
        data.append({"reason":"build-script-executed","package_id":"registry+https://github.com/rust-lang/crates.io-index#"+n+"@"+v})
    data.append({"reason":"build-finished","success":True})
    return "\n".join(map(json.dumps,data))
class BuildGraphTests(unittest.TestCase):
    def test_exact(self):check_tree(tree(),REVIEW);check_messages(msgs(),REVIEW)
    def test_inactive(self):
        for p in ("wasm-bindgen v0.2.130","tinyvec v1.13.3"):
            with self.subTest(p=p),self.assertRaises(ValueError):
                check_tree(tree()+"\n"+p,REVIEW)
    def test_tinyvec_compiled_rejected(self):
        extra={"reason":"compiler-artifact","package_id":"registry+https://github.com/rust-lang/crates.io-index#tinyvec@1.13.3"}
        with self.assertRaises(ValueError):check_messages(msgs()+"\n"+json.dumps(extra),REVIEW)
    def test_missing(self):
        with self.assertRaises(ValueError):check_tree("\n".join(tree().splitlines()[:-1]),REVIEW)
    def test_unreviewed_script(self):
        with self.assertRaises(ValueError):check_messages(msgs()+"\n"+json.dumps({"reason":"build-script-executed","package_id":"registry+https://github.com/rust-lang/crates.io-index#syn@2.0.119"}),REVIEW)
    def test_unsuccessful(self):
        with self.assertRaises(ValueError):check_messages(msgs().replace('"success": true','"success": false'),REVIEW)
