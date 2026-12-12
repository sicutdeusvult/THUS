"""Advisory screen of the exact static inventory. No Cargo or crate code execution.
A clean screen is not source review, license approval or authorization to compile.
"""
import argparse
import datetime
import json
from pathlib import Path
import tomllib
import urllib.request
from sdk_inventory import graph, require, sha, PIN

INVENTORY_SHA = "225eab4c6db0dc308ab892a7da4b2c2913f82ed6561a30c9135700fa73327cef"
INVENTORY_RUN = 48466784083
INVENTORY_ARTIFACT = 16363544242
INVENTORY_ZIP_SHA = "c58d56f2c8c5ca9cf136e95dd6298c0dc73d7e4cbfaf4fb8bd8ac3b8aa52be53"
URL = "https://api.osv.dev/v1/querybatch"
MAX_RESPONSE = 8 * 1024 * 1024

def identities(lock, report):
    packages = graph(lock)
    expected = {(p["name"], p["version"]): p["checksum"] for p in packages}
    observed = {}
    for p in report["packages"]:
        k = p["name"], p["version"]
        require(k not in observed, "duplicate inventory package")
        require(p["yanked"] is False, "yanked inventory package")
        observed[k] = p["archiveSha256"]
    require(observed == expected, "inventory differs from exact lock graph")
    require(report["registryPackageCount"] == len(expected), "inventory count mismatch")
    return sorted(expected)

def queries(keys):
    return [{"package": {"ecosystem": "crates.io", "name": n}, "version": v} for n,v in keys]

def results(keys, response):
    require(isinstance(response, dict) and isinstance(response.get("results"), list),
            "missing OSV results")
    items = response["results"]
    require(len(items) == len(keys), "incomplete OSV batch")
    out = []
    for (n,v), item in zip(keys, items):
        require(isinstance(item, dict) and set(item) <= {"vulns", "next_page_token"},
                "unexpected OSV result")
        require(not item.get("next_page_token"), "paginated OSV result requires explicit review")
        vulns = item.get("vulns", [])
        require(isinstance(vulns, list), "invalid advisory list")
        ids = []
        for vuln in vulns:
            require(isinstance(vuln, dict) and isinstance(vuln.get("id"), str)
                    and bool(vuln["id"]), "invalid advisory identity")
            ids.append(vuln["id"])
        out.append({"name": n, "version": v, "advisoryIds": sorted(set(ids))})
    return out

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("unexpected advisory service redirect")

def lookup(keys):
    body = json.dumps({"queries": queries(keys)}).encode()
    req = urllib.request.Request(URL, data=body, headers={
        "Content-Type": "application/json", "User-Agent": "THUS-Farm-static-review/1"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as r:
        require(r.status == 200 and r.geturl() == URL, "unexpected OSV response")
        raw = r.read(MAX_RESPONSE + 1)
    require(len(raw) <= MAX_RESPONSE, "OSV response too large")
    return results(keys, json.loads(raw))

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("candidate", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path)
    a = parser.parse_args()
    require(sha(a.manifest.read_bytes()) == PIN["Cargo.toml"], "manifest changed")
    for name, digest in PIN.items():
        require(sha((a.candidate / name).read_bytes()) == digest, f"candidate mismatch {name}")
    inv = (a.candidate / "SDK-INVENTORY.json").read_bytes()
    require(sha(inv) == INVENTORY_SHA, "static inventory changed")
    inventory = json.loads(inv)
    keys = identities(tomllib.loads((a.candidate / "Cargo.lock").read_text()), inventory)
    observed = []
    for i in range(0, len(keys), 40):
        observed.extend(lookup(keys[i:i+40]))
    require(len(observed) == len(keys), "incomplete advisory screen")
    hits = [p for p in observed if p["advisoryIds"]]
    report = {
        "scope": "unsigned, time-scoped OSV registry advisory screen; not source or license review",
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "service": URL, "inventoryRun": INVENTORY_RUN, "inventoryArtifact": INVENTORY_ARTIFACT,
        "observedInventoryZipSha256": INVENTORY_ZIP_SHA,
        "inventorySha256": INVENTORY_SHA, "lockSha256": PIN["Cargo.lock"],
        "packageCount": len(observed), "packages": observed, "advisoryHits": hits,
        "sourceSecurityReviewed": False, "licensesReviewed": False,
        "dependencyCodeExecuted": False, "sbfToolchainVerified": False,
    }
    a.output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"OSV: {len(observed)} exact registry versions; {len(hits)} packages with advisory hits.")
    for p in hits:
        print(p["name"], p["version"], p["advisoryIds"])
    require(not hits, "advisory hits require explicit review before compilation")

if __name__ == "__main__":
    main()
