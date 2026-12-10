"""Stage exact production identities for isolated compilation/testing, never deployment.
The original non-buildable review binder and all dependency gates remain intact.
"""
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
PROGRAM = "F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi"
MINT = "5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk"
TREASURY = "SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD"
ATA = "Fw8B6zYswVJ61pWkjYZmSXw25MNXaSXuK3P5x9DFQphh"
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
TESTS = ("runtime", "lifecycle", "capacity", "recovery", "terminal-edge")

def need(ok, message):
    if not ok:
        raise ValueError(message)

def sha(b):
    return hashlib.sha256(b).hexdigest()

def key(s):
    n = 0
    for ch in s:
        n = n * 58 + ALPHABET.index(ch)
    b = bytes(len(s) - len(s.lstrip("1"))) + n.to_bytes((n.bit_length()+7)//8, "big")
    need(len(b) == 32, "invalid key length")
    return "[" + ",".join(map(str, b)) + "]"

def patch(b, old, new):
    need(b.count(old) == 1, "identity anchor changed")
    return b.replace(old, new)

def baseline():
    pin = json.loads((ROOT/"research/farm-release/v2-production-baseline.json").read_text())
    need(pin["sourceHead"] == "91a708084ed3c3b0a2f78cd113499a33c9952fc0", "baseline changed")
    need(len(pin["sourceBlobs"]) == 13, "baseline inventory changed")
    files = {}
    for name, blob in pin["sourceBlobs"].items():
        b = (ROOT/name).read_bytes()
        need(hashlib.sha1(b"blob "+str(len(b)).encode()+b"\0"+b).hexdigest() == blob, "baseline drift "+name)
        files[name] = b
    profile = json.loads((ROOT/"research/farm-release/confirmed-campaign.json").read_text())
    treasury = json.loads(files["research/farm-release/treasury-recovery-config.json"])
    need((profile["proposedProgramId"],profile["mint"],profile["decimals"]) == (PROGRAM,MINT,6), "profile identity changed")
    need((treasury["treasuryOwner"],treasury["treasuryTokenAccount"],treasury["mint"]) == (TREASURY,ATA,MINT), "treasury changed")
    for k,v in {"budgetRaw":"60000000000000","durationTicks":"31536000","fullTermRateNum":"73","fullTermRateDen":"200","principalCapRaw":"164000000000000","minDepositRaw":"300000000000","walletCapRaw":"500000000000","exitDelaySeconds":"604800","startUnixTimestamp":None,"endUnixTimestamp":None}.items():
        need(profile[k] == v, "economic profile changed "+k)
    for k in ("mainnetDeploymentApproved","fundingApproved","authorityChangeApproved","immutabilityApproved","independentReviewComplete","productionExecutableVerified"):
        need(profile[k] is False and treasury[k] is False, "approval state changed "+k)
    return files

def bound(files):
    out = {}
    for name,b in files.items():
        if not name.startswith("research/farm-v2/"):
            continue
        dest = "research/farm-program/native-plan.rs" if name.endswith("/sbf-root.rs") else name
        if name.endswith("/native-invocation.rs"):
            b = patch(b,b"const PROGRAM:Key=[10;32]; // local synthetic identity, not proposed production key",("const PROGRAM:Key="+key(PROGRAM)+"; // production identity, isolated candidate").encode())
            b = patch(b,b"const MINT:Key={let mut k=[0;32];k[31]=1;k};",("const MINT:Key="+key(MINT)+";").encode())
        out[dest] = b
    need(len(out)==8,"application inventory changed")
    return out

def record(files):
    out=bound(files)
    return {"schema":1,"scope":"production identities; isolated unsigned build candidate; not deployment authorization","program":PROGRAM,"mint":MINT,"treasuryOwner":TREASURY,"treasuryTokenAccount":ATA,"sources":{n:sha(b) for n,b in out.items()},"mainnetDeploymentApproved":False,"fundingApproved":False,"independentReviewComplete":False,"productionExecutableVerified":False}

def stage(work):
    files=baseline()
    for name,b in bound(files).items():
        original="research/farm-v2/sbf-root.rs" if name.endswith("/native-plan.rs") else name
        p=work/name
        need(p.read_bytes()==files[original],"staged baseline differs "+name)
        p.write_bytes(b)
    (work/"production-identity.json").write_text(json.dumps(record(files),indent=2,sort_keys=True)+"\n")

def tests(work):
    baseline()
    for name in TESTS:
        p=work/"research/farm-v2"/(name+".test.mjs")
        b=p.read_bytes()
        old=b"const program=new PublicKey(Buffer.alloc(32,10)),mint=new PublicKey('11111111111111111111111111111112');"
        new=("const program=new PublicKey('"+PROGRAM+"'),mint=new PublicKey('"+MINT+"');").encode()
        b = patch(b, old, new)
        if name == "terminal-edge":
            # Only the synthetic mint should derive a different treasury ATA.
            synthetic = f"assert.notEqual(key(recipient),'{ATA}','synthetic mint, not real THUS ATA');"
            production = (
                f"assert.equal(key(recipient),'{ATA}','fixed THUS treasury ATA');\n"
                "  assert.equal(config.treasuryTokenAccount,key(recipient));\n"
                "  assert.equal(config.mint,key(mint));\n"
                "  assert.equal(config.tokenProgram,key(token));"
            )
            b = patch(b, synthetic.encode(), production.encode())
        p.write_bytes(b)

def verify(work):
    need(json.loads((work/"production-identity.json").read_text())==record(baseline()),"production identity evidence differs")

if __name__=="__main__":
    mode,work=sys.argv[1:]
    {"source":stage,"tests":tests,"verify":verify}[mode](Path(work))
