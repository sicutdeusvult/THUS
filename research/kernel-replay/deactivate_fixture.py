"""Independent byte fixture and oracle for a synthetic Stake Deactivate.
Only the loader account data is captured from mainnet. No RPC, keys or signing."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import struct
from verify import load, require

LOADER='BPFLoaderUpgradeab1e11111111111111111111111'
STAKE='Stake11111111111111111111111111111111111111'
SLOT=469268065
EPOCH=1099
MAX=2**64-1

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def stake_bytes(deactivation):
    raw=bytearray(200)
    struct.pack_into('<I',raw,0,2)
    struct.pack_into('<Q',raw,4,2282880)
    raw[12:44]=bytes([2])*32
    raw[44:76]=bytes([3])*32
    raw[92:124]=bytes([4])*32
    raw[124:156]=bytes([5])*32
    struct.pack_into('<QQQdQ',raw,156,2000000000,1098,deactivation,0.25,0)
    # Preserve the three trailing bytes beyond the serialized StakeStateV2.
    raw[197:200]=b'\xa5\x5a\x11'
    return bytes(raw)

def fixtures():
    return {
        'stake-before.bin':stake_bytes(MAX),
        'stake-expected.bin':stake_bytes(EPOCH),
        'authority-before.bin':b'',
        'deactivate-instruction.bin':struct.pack('<I',5),
        'clock-before.bin':struct.pack('<QqQQq',SLOT,1700000000,EPOCH,EPOCH+1,1700000000),
        'rent-before.bin':struct.pack('<QdB',3480,2.0,50),
        'epoch-rewards-before.bin':bytes(81),
    }

def prepare(observation, pin, out):
    o=load(observation/'observation.json')
    i=load(observation/'identity.json')
    require(o['program']==i['program']==STAKE and o['programData']==i['programData'],
            'wrong observed program')
    require(i['exactPinMatch'] is True and i['commitment']=='finalized'
            and i['sha256']==pin['elfSha256'] and i['bytes']==pin['elfBytes']
            and i['upgradeAuthority'] is None, 'wrong captured identity')
    program=o['programAccount']; pd=o['programDataAccount']
    require(program['owner']==pd['owner']==LOADER and program['executable'] is True
            and pd['executable'] is False,'wrong loader flags')
    raw=base64.b64decode(program['dataBase64'],validate=True)
    data=base64.b64decode(pd['dataBase64'],validate=True)
    require(len(raw)==36 and int.from_bytes(raw[:4],'little')==2 and
            len(data)==pin['elfBytes']+45 and int.from_bytes(data[:4],'little')==3
            and int.from_bytes(data[4:12],'little')==443232000 and data[12]==0,
            'invalid upgradeable-loader bytes')
    elf=(observation/'stake.so').read_bytes()
    require(data[45:]==elf and sha(elf)==pin['elfSha256'],'ELF data-region mismatch')
    files={**fixtures(),'program-before.bin':raw,'programdata-before.bin':data}
    for name,value in files.items():
        (out/name).write_bytes(value)
    record={'schema':1,'scope':'Synthetic instruction environment with captured loader account data',
            'featureSlot':SLOT,'clockEpoch':EPOCH,'clockIsHistoricalObservation':False,
            'initialCompute':200000,'programId':STAKE,'programData':i['programData'],
            'captureSlot':i['contextSlot'],'elfSha256':sha(elf),
            'accounts':[{'index':0,'role':'captured program data; synthetic balance','lamports':'1'},
                        {'index':1,'role':'synthetic stake; writable, not signer','lamports':'2002282880'},
                        {'index':2,'role':'synthetic authority; read-only; signer only in authorized case','lamports':'1000000000'}],
            'programDataLamports':'1','sysvars':['clock','rent','epochRewards'],
            'otherSysvars':'absent','sha256':{k:sha(v) for k,v in files.items()}}
    (out/'deactivate-fixture.json').write_text(json.dumps(record,indent=2,sort_keys=True)+'\n')

def verify(out):
    record=load(out/'deactivate-fixture.json')
    for name,digest in record['sha256'].items():
        require(sha((out/name).read_bytes())==digest,'input changed: '+name)
    for name,expected in fixtures().items():
        require((out/name).read_bytes()==expected,'fixture changed: '+name)
    reports=[]
    for label,status,expected in [('authorized','success',stake_bytes(EPOCH)),
                                  ('unsigned','missing-signature',stake_bytes(MAX))]:
        r=load(out/(label+'-result.json'))
        require(r['schema']=='thus-stake-deactivate-v1' and r['case']==label
                and r['status']==status and r['committed'] is False
                and r['kernelExecution'] is False and r['accountMetadataUnchanged'] is True
                and r['keysUnchanged'] is True,'wrong result or scope')
        require(r['computeBefore']==200000 and type(r['computeAfter']) is int
                and 0<=r['computeAfter']<200000,'invalid compute observation')
        outputs=[(out/f'{label}-account-{n}.bin').read_bytes() for n in range(3)]
        require(outputs==[(out/'program-before.bin').read_bytes(),expected,b''],
                'exact account data mismatch: '+label)
        require((out/(label+'-return.bin')).read_bytes()==b'','unexpected return data')
        reports.append({**r,'accountDataSha256':[sha(x) for x in outputs],
                        'stakeBytes':len(expected),'exactExpectedBytesMatch':True})
    result={'schema':1,'scope':'Two synthetic instruction-level executions of the exact captured ELF in the pinned compiled SVM; comparison to independent expected raw bytes, not a second runtime or kernel proof.',
            'elfSha256':record['elfSha256'],'featureSlot':SLOT,'cases':reports,
            'transactionCommitVerified':False,'molluskRawComparison':False,'kernelStakeExecution':False}
    (out/'deactivate-evidence.json').write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
    print(json.dumps(result,sort_keys=True))

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=('prepare','verify'))
    parser.add_argument('paths',nargs='+',type=Path)
    args=parser.parse_args()
    if args.mode=='prepare':
        observation,pins,out=args.paths
        prepare(observation,load(pins),out)
    else:
        (out,)=args.paths
        verify(out)
if __name__=='__main__':
    main()
