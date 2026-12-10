#!/usr/bin/env python3
"""Offline consistency checks of the pinned, unsigned Farm V2 review evidence.
No code from the archives is executed or extracted; no network or signer.
This does not perform an independent audit or authorize release.
"""
import base64
import hashlib
import json
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
import re
import struct
import sys
import zipfile

PINS = {
    16417226051: 'e722da2585cd97470ef986dc730f89a629efe38b31acad7190b433181aa67411',
    16417871378: 'fbeb6691b3f5402b4b963d2a2b0ca2cefcd206aed315070eb552bc19f4681282',
    16417601806: '1ee71eda2ca4b4294c279962c06b9aac1a59671ae323bf87da6ae79ce80f2842',
    16417421329: '17413be44379b2824939edc2c72f4b6d72d625354645be72ef4f9555d677b174',
    16415909076: '9295107056abc7d12277c80c90f516f53299cbc6aad0ba09d0d4ffe9368bbd04',
    16418896197: 'ae8fcbd6131660f1b8fae060eab16600d142591e31b6950f163e77734118ea64',
    16421184711: '36b89bf7b2b02a75c92dbd34e318fa5e7ced6c8537fcf2110265d0e315d17478',
    16422249127: '6d3f39804abc6bfde1af585a28799e7b7ac56b06f357dec4fac3b5159df592a1',
    16424450129: '9e9f0c95a3713b54022e660d33b74ca35027c620f2a65b9fb8fa46f488d3c45c',
    16424165486: 'ae5fdb7acbb7f93e4d893cb9c631bb530032245f72f4c8c824722baa3cd9c97f',
    16422019553: 'f69cbcb5efe26a310c1162af3b89f114d4970572fc0a5e4134a08ff25c94118a',
}
BASE='cab4f9a85a2b71f0ef04dbfacfc55c998590c02d'
DRAFT='22c85be65e3dc99386f8e6f59f229e3df3a332dc'
CLOCK_HEAD='7ba35ad8472881d489b5812c2d9a713714e6b38a'
ELF='1e4df39b20c940210e8e29ad4610941e00e1d6653f112e12b55eabfdbf95e8b9'
PROGRAM='F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi'
MINT='5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk'
TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
PD='3gvYRKWyXRR9xKWe1ZjPhLY5ZJRN7KDB4rFZFGoJfFk2'
LOADER='BPFLoaderUpgradeab1e11111111111111111111111'
TOKEN_ELF='8190d3f7ceb6cb7a7a8d8924bff89f9f611e15ce1f806f2b6237f3311a98f697'
GENESIS='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
FLAGS=('programKeyRoleVerified','programKeyPossessionVerified','unspentRewardPolicyReviewed',
       'productionCompilationAllowed','productionExecutableVerified','independentReviewComplete',
       'mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved')
TARGETS={
    16422249127: ('farm-budget-audit.txt','ThusFarmBudget','initial_valid advance_preserves deposit_preserves settle_preserves reachable_valid payout_envelope paid_within_budget reserve_not_exhausted_before_end'),
    16424450129: ('farm-wallet-policy-audit.txt','ThusFarmWalletPolicy','claim_delta_exact claims_telescope claim_reservation_exact claim_preserves claim_reachable unrequested_exit_rejected early_exit_rejected exit_ready_at_deadline exit_ready_after_deadline'),
    16424165486: ('farm-v2-ledger-audit.txt','ThusFarmV2Ledger','total_append total_split earned_mono claimed_scaled_le pending_advance_one pending_advance_all claim_pending_exact claim_reserve_exact initial_valid advance_preserves deposit_preserves claim_preserves exit_preserves projected_payout_envelope fixed_campaign_margin'),
}

def need(ok, msg):
    if not ok:
        raise ValueError(msg)

def sha(b): return hashlib.sha256(b).hexdigest()
def readj(z,n): return json.loads(z.read(n))
def false_flags(r,names):
    need(all(r.get(k) is False for k in names),'approval flag missing or not false')
def raw(a):
    b=base64.b64decode(a['data'][0],validate=True)
    need(a['data']==[base64.b64encode(b).decode(),'base64'] and a['space']==len(b),'invalid raw account')
    return b

def key(s):
    alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    n=0
    for c in s: n=n*58+alphabet.index(c)
    b=b'\0'*(len(s)-len(s.lstrip('1')))+n.to_bytes((n.bit_length()+7)//8,'big')
    need(len(b)==32,'invalid key length');return b

def rust_key(s): return b'['+b','.join(str(v).encode() for v in key(s))+b']'
def patch(src,a,b):
    need(src.count(a)==1,'source patch anchor changed');return src.replace(a,b)

def verify(directory):
    with ExitStack() as stack:
        archives={}
        for id,digest in PINS.items():
            p=directory/f'github-actions-artifact-{id}.zip'
            need(p.stat().st_size<=32*1024*1024,'archive too large')
            need(sha(p.read_bytes())==digest,f'ZIP digest mismatch: {id}')
            z=stack.enter_context(zipfile.ZipFile(p))
            need(len(z.namelist())==len(set(z.namelist())) and sum(i.file_size for i in z.infolist())<=128*1024*1024,'archive layout differs')
            archives[id]=z
        inp=archives[16417226051];manifest=inp.read('INPUTS.sha256');names=set()
        for line in manifest.decode().splitlines():
            digest,path=line.split('  ./',1)
            need(path not in names and sha(inp.read(path))==digest,'input member mismatch: '+path);names.add(path)
        need(names==set(inp.namelist())-{'INPUTS.sha256'},'unlisted input member')
        need(inp.read('source-head.txt').decode().strip()==BASE,'input head differs')
        blobs=[]
        for id,replica in [(16417871378,'a'),(16417601806,'b'),(16417421329,'a')]:
            z=archives[id];ctx=readj(z,'build-context.json');b=z.read('thus_farm_sbf_candidate.so')
            need(ctx['sourceHead']==BASE and ctx['runId']=='48570437416' and ctx['replica']==replica,'build context differs')
            need(z.read('source-head.txt').decode().strip()==BASE and z.read('INPUTS.sha256')==manifest and ctx['inputManifestSha256']==sha(manifest),'build input differs')
            need(len(b)==122928 and sha(b)==ELF and b[:4]==b'\x7fELF','local ELF identity differs');blobs.append(b)
        need(blobs[0]==blobs[1]==blobs[2],'whole ELF mismatch')
        repro=readj(archives[16417421329],'reproducibility.json')
        need(repro['byteIdentical'] is True and repro['normalizationApplied'] is False and repro['sourceHead']==BASE and repro['elfSha256']==ELF and repro['inputManifestSha256']==sha(manifest),'reproduction report differs')
        false_flags(repro,['mainnetDeploymentApproved','signedAttestationVerified'])
        draft=archives[16418896197];d=readj(draft,'source-binding.json')
        need(draft.read('source-head.txt').decode().strip()==DRAFT and d['baselineSourceHead']==BASE and d['terms']=={'startUnixTimestamp':None,'endUnixTimestamp':None},'source draft identity differs')
        false_flags(d,FLAGS)
        need(len(d['baselineFiles'])==10 and len(d['sources'])==6,'source manifest coverage differs')
        for path,meta in d['baselineFiles'].items():
            staged='research/farm-program/native-plan.rs' if path=='research/farm-v2/sbf-root.rs' else path
            b=inp.read(staged)
            need(meta=={'gitBlobSha1':hashlib.sha1(f'blob {len(b)}\0'.encode()+b).hexdigest(),'sha256':sha(b),'bytes':len(b)},'source baseline differs: '+path)
        need(d['confirmedProfile']['mint']==MINT and d['confirmedProfile']['proposedProgramId']==PROGRAM,'confirmed identity differs')
        for name in ['native-policy.rs','native-lifecycle.rs','runtime-entry.rs','runtime-lifecycle.rs','native-invocation.rs','sbf-root.rs']:
            path='research/farm-program/native-plan.rs' if name=='sbf-root.rs' else 'research/farm-v2/'+name
            b=inp.read(path)
            if name=='native-invocation.rs':
                b=patch(b,b'const PROGRAM:Key=[10;32]; // local synthetic identity, not proposed production key',b'const PROGRAM:Key='+rust_key(PROGRAM)+b'; // proposed production identity; source review only')
                b=patch(b,b'const MINT:Key={let mut k=[0;32];k[31]=1;k};',b'const MINT:Key='+rust_key(MINT)+b';')
                b=patch(b,b'const START:i64=1_800_000_000; // synthetic immutable start, not production',b'const START:i64=0; // review timestamp; zero means unset')
            elif name=='sbf-root.rs':
                b=patch(b,b'#[cfg(not(target_os = "solana"))]',b'compile_error!("V2 production source review only; separate reviewed build required");\n#[cfg(not(target_os = "solana"))]')
            need(b==draft.read(name) and sha(b)==d['sources'][name],'unexpected source delta: '+name)
        need(set(draft.namelist())==set(d['sources'])|{'source-binding.json','source-head.txt'},'unexpected draft member')
        clockzip=archives[16421184711];raw_name='observation/raw-release-clock.json'
        o=readj(clockzip,raw_name);c=readj(clockzip,'observation/release-clock-report.json')
        need(clockzip.read('source-head.txt').decode().strip()==CLOCK_HEAD and c['rawObservationFileSha256']==sha(clockzip.read(raw_name)),'clock evidence identity differs')
        false_flags(c,FLAGS)
        need(o['commitment']=='finalized' and o['genesisBefore']==o['genesisAfter']==GENESIS and o['batch']['context']['slot']==c['contextSlot']==479854587,'observed chain identity differs')
        need(o['addresses']==[v['address'] for v in d['addresses'].values()]+[MINT,TOKEN,PD,'SysvarC1ock11111111111111111111111111111111'],'observed addresses differ')
        values=o['batch']['value'];need(len(values)==10 and values[:6]==[None]*6,'observed vacancy differs')
        mint,token,pd,clock=values[6:];m=raw(mint);t=raw(token);p=raw(pd);cl=raw(clock)
        need(mint['owner']==TOKEN and not mint['executable'] and len(m)==82 and m[:4]==m[46:50]==bytes(4) and m[44:46]==b'\x06\x01' and struct.unpack_from('<Q',m,36)[0]==955061853968500,'raw mint differs')
        need(token['owner']==pd['owner']==LOADER and token['executable'] and not pd['executable'] and t==struct.pack('<I',2)+key(PD),'raw Token pointer differs')
        need(p[:12]==struct.pack('<IQ',3,419472000) and p[12]==0 and len(p[45:])==108600 and sha(p[45:])==TOKEN_ELF,'raw Token ProgramData differs')
        need(clock['owner']=='Sysvar1111111111111111111111111111111111111' and not clock['executable'] and len(cl)==40 and sha(cl)==c['clock']['rawSha256'],'raw Clock differs')
        need(struct.unpack_from('<QqQQq',cl)==(479854587,1796845733,1110,1111,1796917489),'raw Clock values differ')
        need(c['terms']['startUnixTimestamp'] is None and c['terms']['endUnixTimestamp'] is None and c['terms']['reviewStartLeadMatched'] is False,'unexpected launch dates')
        runtime=archives[16415909076];totals=Counter()
        for name,accepted,rejected,repairs in [('runtime-v2.json',12,13,0),('lifecycle-v2.json',7,10,0),('capacity-v2.json',2626,7,0),('recovery-v2.json',8,6,6)]:
            r=readj(runtime,name);false_flags(r,['mainnetDeploymentApproved','productionExecutableVerified'])
            need(r['elfSha256']==ELF and r['elfBytes']==122928,'runtime binary differs')
            counts=Counter()
            for e in r['evidence']:
                need(all(re.fullmatch('[0-9a-f]{64}',e[k]) for k in ('preStateSha256','postStateSha256')),'malformed state hash')
                if e['kind']=='rejection':
                    need(e['preStateSha256']==e['postStateSha256'],'rejected state changed');counts['rejected']+=1
                else:
                    need(e['computeUnits']>0,'missing compute evidence');counts['repairs' if e['kind']=='repair' else 'accepted']+=1
            need(counts==Counter(accepted=accepted,rejected=rejected,repairs=repairs) and (r['accepted'],r['rejected'],r.get('repairs',0))==(accepted,rejected,repairs),'runtime counts differ: '+name)
            totals.update(counts)
            if name=='capacity-v2.json':
                need((r['finalPaidRaw'],r['finalRewardVaultRaw'],r['finalPrincipalRaw'])==('59860000000000','140000000000','0') and r['checkpoints'][-1]['reserved']=='0' and len(r['checkpoints'])==8,'final capacity balances differ')
            if name in ('lifecycle-v2.json','recovery-v2.json'):
                label,cpis=('bootstrap-transaction-rollback',3) if name.startswith('lifecycle') else ('compound-exit-rollback',2)
                matches=[e for e in r['evidence'] if e.get('label')==label]
                need(len(matches)==1 and matches[0]['successfulTokenCpis']==cpis,'rollback witness differs')
        audit_count=0
        for id,(name,namespace,targets) in TARGETS.items():
            found={}
            for line in archives[id].read(name).decode().splitlines():
                m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
                need(m is not None and m[1] not in found,'malformed or duplicate audit target')
                found[m[1]]=set(filter(None,(a.strip() for a in (m[3] or '').split(','))))
            need(set(found)=={namespace+'.'+t for t in targets.split()} and all(a<={'propext','Classical.choice','Quot.sound'} for a in found.values()),'audit targets or axioms differ')
            audit_count+=len(found)
        native=archives[16422019553];n=readj(native,'farm-v2-differential.json')
        need((n['cases'],n['accepted'],n['rejected'])==(2932,2904,28) and n['sourceSha256']==d['baselineFiles']['research/farm-v2/native-policy.rs']['sha256'],'native comparison differs')
        false_flags(n,['productionExecutableVerified','mainnetDeploymentApproved'])
        need('11 passed; 0 failed; 0 ignored' in native.read('farm-v2-native-tests.txt').decode(),'native test result differs')
        for line in native.read('farm-v2-native-sources.sha256').decode().splitlines():
            digest,path=line.split('  ',1);need(digest==sha(inp.read(path)),'native source differs')
        return {'scope':'unsigned historical evidence consistency only; not independent audit or release approval','archives':len(archives),'inputMembers':len(names),'identicalElfs':len(blobs),'guardedSources':6,'runtime':dict(totals),'auditTargets':audit_count,'nativeComparisons':n['cases'],'clockSlot':c['contextSlot'],'independentReviewComplete':False,'productionCompilationAllowed':False,'mainnetDeploymentApproved':False,'fundingApproved':False}

if __name__=='__main__':
    if len(sys.argv)!=2: raise SystemExit('usage: verify_v2_review.py DIRECTORY_OF_EXACT_ZIPS')
    print(json.dumps(verify(Path(sys.argv[1])),indent=2,sort_keys=True))
