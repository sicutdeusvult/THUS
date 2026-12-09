"""Independent feature conversion and evidence checks for the isolated SVM job."""
import argparse
import hashlib
import json
from pathlib import Path
import re

ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
ALLOWED = {'propext','Classical.choice','Quot.sound'}
NAMES = {'ThusReplay.'+n for n in ('step_refines','bounded_refines','loader_refines',
                                    'kernel_exit','kernel_fuel_exhaustion','kernel_meter_exhaustion')}
def require(ok, message):
    if not ok:
        raise ValueError(message)
def pairs(values):
    result = {}
    for key, value in values:
        require(key not in result, 'duplicate JSON key: '+key)
        result[key] = value
    return result
def load(path):
    return json.loads(Path(path).read_text(), object_pairs_hook=pairs)
def git_blob(data):
    return hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def key_prefix(key):
    require(type(key) is str and 0 < len(key) <= 44, 'invalid feature address')
    n = 0
    for ch in key:
        require(ch in ALPHABET, 'invalid base58')
        n = n*58+ALPHABET.index(ch)
    require(n < 2**256, 'feature address too large')
    raw = n.to_bytes(32,'big')
    require(len(raw)-len(raw.lstrip(b'\0')) == len(key)-len(key.lstrip('1')), 'noncanonical feature address')
    return int.from_bytes(raw[:8],'little')
def convert(snapshot, definitions, pin):
    require(git_blob(snapshot) == pin['featureSnapshotBlob'], 'feature snapshot blob mismatch')
    require(git_blob(definitions) == pin['featureDefinitionsBlob'], 'feature definitions blob mismatch')
    data=json.loads(snapshot,object_pairs_hook=pairs)
    require(type(data['slot']) is int and data['slot']==pin['featureSlot'], 'feature slot mismatch')
    entries=re.findall(r'(?m)^\s*\|\s*\.([A-Za-z0-9_]+)\s*=>\s*(0x[0-9a-fA-F]+)\s*$', definitions.decode())
    mapping={int(value,16):name for name,value in entries}
    require(len(entries)==len(mapping)==len(set(mapping.values()))==pin['featureCount'], 'duplicate or missing feature identifiers')
    require(type(data['features']) is dict and len(data['features'])==len(mapping), 'feature count mismatch')
    seen=set()
    active=[]
    for key, value in data['features'].items():
        p=key_prefix(key)
        require(p in mapping and p not in seen,'unknown or duplicate feature prefix')
        seen.add(p)
        if value is None or value=='pending':
            continue
        require(type(value) is int and 0 <= value <= data['slot'], 'invalid activation slot')
        active.append((mapping[p],value))
    require(seen==set(mapping) and len(active)==pin['activeFeatures'], 'feature coverage mismatch')
    return sorted(active)
def feature_source(active, slot):
    body=',\n  '.join(f'(.{name}, {value})' for name,value in active)
    return ('import Svm.Spec.Mainnet\n\nnamespace ThusReplay\nopen Svm\n'
            f'def historicalSlot : Nat := {slot}\n'
            'def historicalActive : List (Feature × Nat) := [\n  '+body+'\n]\n'
            'def historicalFeatures : FeatureSet :=\n'
            '  { active := fun f => historicalActive.any (fun p => p.1 == f)\n'
            '    activationSlot := fun f => ((historicalActive.find? (fun p => p.1 == f)).map Prod.snd).getD 0 }\n'
            'end ThusReplay\n')
def audit(log):
    found={}
    for line in log.splitlines():
        m=re.fullmatch(r"'(.+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
        if m:
            require(m[1] not in found,'duplicate theorem audit')
            axioms={v.strip() for v in (m[3] or '').split(',') if v.strip()}
            require(axioms <= ALLOWED,'unexpected axiom in '+m[1]+': '+str(sorted(axioms-ALLOWED)))
            found[m[1]]=sorted(axioms)
    require(set(found)==NAMES,'missing or unexpected theorem reports')
    return {'targets':len(found),'theorems':found,'allowedAxioms':sorted(ALLOWED)}
def check_loader(out,pin,identity):
    require(identity['exactPinMatch'] is True and identity['commitment']=='finalized'
            and identity['sha256']==pin['elfSha256'] and identity['bytes']==pin['elfBytes']
            and identity['upgradeAuthority'] is None, 'wrong captured ELF identity')
    r=load(out/'loader-result.json')
    require(r['schema']=='thus-svm-loader-v1' and r['featureSlot']==pin['featureSlot']
            and r['activeFeatures']==pin['activeFeatures'] and r['elfBytes']==pin['elfBytes']
            and r['verifierAccepted'] is True and r['stakeInstructionExecuted'] is False
            and r['kernelElfExecution'] is False,'incorrect loader scope')
    for k in ('imageBytes','textAt','textBytes','textWords','entryPc','sbpfVersion'):
        require(type(r[k]) is int and r[k]>=0,'invalid loader field '+k)
    require(0<r['imageBytes']<=8*1024*1024 and r['sbpfVersion']<=3 and
            r['textBytes']==8*r['textWords'] and 0<r['textWords'] and
            r['textAt']+r['textBytes']<=r['imageBytes'] and r['entryPc']<r['textWords'],'invalid loaded extents')
    image=(out/'loaded-image.bin').read_bytes()
    require(len(image)==r['imageBytes'],'loaded image length mismatch')
    words=load(out/'loaded-words.json')
    require(type(words) is list and len(words)==r['textWords'],'instruction word count mismatch')
    for i,word in enumerate(words):
        require(type(word) is str and re.fullmatch(r'0|[1-9][0-9]{0,19}',word) is not None,'invalid word')
        offset=r['textAt']+8*i
        require(int(word)==int.from_bytes(image[offset:offset+8],'little'),'loaded instruction word mismatch at '+str(i))
    return {**r,'scope':'Executable loader observation under a historical feature snapshot; kernel examples are synthetic.',
            'capturedElfSha256':pin['elfSha256'],'captureContextSlot':identity['contextSlot'],
            'loadedImageSha256':sha(out/'loaded-image.bin'),'loadedWordsSha256':sha(out/'loaded-words.json')}
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=('features','audit','loader'))
    parser.add_argument('paths',nargs='+',type=Path)
    a=parser.parse_args()
    if a.mode=='features':
        snapshot,definitions,pins,output=a.paths
        pin=load(pins)
        active=convert(snapshot.read_bytes(),definitions.read_bytes(),pin)
        output.write_text(feature_source(active,pin['featureSlot']))
        print(f"Historical profile: {pin['featureCount']} mapped; {len(active)} active at {pin['featureSlot']}")
    elif a.mode=='audit':
        log,output=a.paths
        result=audit(log.read_text())
        output.write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
        print(f"Kernel/refinement adapter: {result['targets']} permitted-axiom theorem reports")
    else:
        directory,pins,identity=a.paths
        result=check_loader(directory,load(pins),load(identity))
        (directory/'loader-evidence.json').write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
        print(json.dumps(result,sort_keys=True))
if __name__=='__main__':
    main()
