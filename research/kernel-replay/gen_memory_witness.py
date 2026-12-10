"""Generate compact exact-byte memory-operation proof candidates.

Native traces select individual operands and region snapshots; no native
trace is trusted as proof. Validate each selected word against the captured
loaded text, independently reconstruct the entire before/after byte regions,
then generate ordinary kernel proofs for compact evaluation and reference
read/write correspondence. These are isolated memory-operation certificates,
not a complete-state execution chain or a theorem about trace reachability.
"""
import argparse
import hashlib
import json
from pathlib import Path
from verify import load, require

MAX_BUFFER=2**20
LOAD_OPS={0x71:1,0x69:2,0x61:4,0x79:8}
STORE_OPS={0x72:1,0x6a:2,0x62:4,0x7a:8,0x73:1,0x6b:2,0x63:4,0x7b:8}
CASES=('unsigned','authorized')
KINDS=('load','store')

def sha(b):
    return hashlib.sha256(b).hexdigest()

def compress(raw):
    """Balanced tree of literal leaves and uniform runs, no repeated append."""
    pieces=[]; literal=bytearray(); i=0
    def flush():
        if literal:
            pieces.append(('leaf',bytes(literal)))
            literal.clear()
    while i<len(raw):
        j=i+1
        while j<len(raw) and raw[j]==raw[i]:
            j+=1
        if j-i>=8:
            flush();pieces.append(('fill',j-i,raw[i]))
        else:
            for v in raw[i:j]:
                literal.append(v)
                if len(literal)==64:
                    flush()
        i=j
    flush()
    def tree(parts):
        if not parts:
            return ('leaf',b'')
        if len(parts)==1:
            return parts[0]
        n=len(parts)//2
        return ('join',tree(parts[:n]),tree(parts[n:]))
    return tree(pieces)

def size(t):
    if t[0]=='fill':return t[1]
    if t[0]=='leaf':return len(t[1])
    return size(t[1])+size(t[2])

def flatten(t):
    if t[0]=='fill':return bytes([t[2]])*t[1]
    if t[0]=='leaf':return t[1]
    return flatten(t[1])+flatten(t[2])

def write(t,i,v):
    tag=t[0]
    if tag=='fill':
        _,n,old=t
        if i>=n or v==old:return t
        return ('join',('fill',i,old),('join',('leaf',bytes([v])),('fill',n-i-1,old)))
    if tag=='leaf':
        if i>=len(t[1]):return t
        return ('leaf',t[1][:i]+bytes([v])+t[1][i+1:])
    n=size(t[1])
    if i<n:return ('join',write(t[1],i,v),t[2])
    return ('join',t[1],write(t[2],i-n,v))

def store(t,off,value,width):
    for i in range(width):
        t=write(t,off+i,(value>>(8*i))&255)
    return t

def term(t):
    tag=t[0]
    if tag=='fill':return f'(.fill {t[1]} {t[2]})'
    if tag=='leaf':return '(.leaf ['+','.join(map(str,t[1]))+'])'
    return '(.join '+term(t[1])+' '+term(t[2])+')'

def sample(directory,case,kind,words):
    name=f'{case}-{kind}'
    r=load(directory/(name+'-memory.json'))
    require(r['schema']==1 and r['case']==case and r['kind']==kind and r['kernelChecked'] is False,
            'invalid sample identity or scope')
    for k in ('attempt','pc','offset','width','bytes'):
        require(type(r[k]) is int and r[k]>=0,'invalid sample integer: '+k)
    require(0<r['attempt']<=200001 and r['pc']<len(words) and 0<r['bytes']<=MAX_BUFFER,
            'sample extent')
    word=int(r['word']);value=int(r['value'])
    require(0<=word<2**64 and 0<=value<2**64 and words[r['pc']]==word,'word differs from pinned image')
    require(r['width']==(LOAD_OPS if kind=='load' else STORE_OPS).get(word&255),'wrong opcode/width')
    require(r['region'] in ('stack','heap','rodata') or r['region'].startswith('input-'),'unexpected region')
    b=(directory/(name+'-before.bin')).read_bytes()
    a=(directory/(name+'-after.bin')).read_bytes()
    off,width=r['offset'],r['width']
    require(len(b)==len(a)==r['bytes'] and off+width<=len(b),'invalid region extent')
    t=compress(b)
    require(flatten(t)==b,'compression mismatch')
    if kind=='load':
        require(a==b and int.from_bytes(b[off:off+width],'little')==value,'native load sample differs')
        result=t
    else:
        expected=b[:off]+(value%(1<<(8*width))).to_bytes(width,'little')+b[off+width:]
        require(a==expected,'native store sample differs')
        result=store(t,off,value,width)
        require(flatten(result)==a,'compact store differs')
    return r,t,result,b,a

def generate(directory,svm):
    words=[int(x) for x in load(svm/'loaded-words.json')]
    require(len(words)==23367,'loaded word extent')
    out=['import ThusCompactBuffer','import ThusStakeTerms',
         'namespace ThusStakeMemory','open Svm ThusCompact ThusStakeKernel',
         'set_option maxRecDepth 16384','set_option maxHeartbeats 20000000']
    check=['import ThusStakeMemoryWitnesses','open ThusStakeMemory',
           'def main (args : List String) : IO Unit := do',
           '  let [path] := args | throw (IO.userError "Usage: check <evidence directory>")',
           '  let dir := System.FilePath.mk path']
    records=[]
    for case in CASES:
        for kind in KINDS:
            r,t,after,b,a=sample(directory,case,kind,words)
            stem=case+'_'+kind
            before=stem+'Before';post=stem+'After'
            off=r['offset'];width=r['width'];value=int(r['value']);word=int(r['word']);pc=r['pc']
            out += [f'def {before} : Buffer := {term(t)}',
                    # The word is read from the paged loaded image through the
                    # proved lookup; the instruction array is never reduced.
                    f'theorem {stem}_word : linkedWords[{pc}]? = some {hex(word)} := by\n'
                    '  rw [linkedWords_get?]\n  decide +kernel']
            if kind=='load':
                out += [f'theorem {stem}_compact : {before}.loadLE {off} {width} = {value} := by\n  decide +kernel',
                        f'theorem {stem}_reference : Svm.loadLE {before}.toBytes {off} {width} = {value} :=\n'
                        f'  (Buffer.load_refines {before} {off} {width}).symm.trans {stem}_compact']
                post=before
            else:
                out += [f'def {post} : Buffer := {term(after)}',
                        f'theorem {stem}_compact : {before}.storeLE {off} {value} {width} = {post} := by\n  decide +kernel',
                        f'theorem {stem}_reference : Svm.storeLE {before}.toBytes {off} {value} {width} = {post}.toBytes :=\n'
                        f'  (Buffer.store_refines {before} {off} {value} {width}).symm.trans\n'
                        f'    (congrArg Buffer.toBytes {stem}_compact)']
            for side,var in [('before',before),('after',post)]:
                file=f'{case}-{kind}-{side}.bin'
                check += [f'  unless (← IO.FS.readBinFile (dir / "{file}")) == {var}.toBytes do',
                          f'    throw (IO.userError "Exact memory literal mismatch: {file}")']
            records.append({**r,'beforeSha256':sha(b),'afterSha256':sha(a),
                            'beforeTerm':before,'afterTerm':post,
                            'scope':'Isolated selected region; reachability is not kernel-checked.'})
    out.append('end ThusStakeMemory')
    check.append('  IO.println "All compact memory terms match the captured native region bytes."')
    source='\n\n'.join(out)+'\n'
    (directory/'ThusStakeMemoryWitnesses.lean').write_text(source)
    (directory/'ThusCheckMemoryTerms.lean').write_text('\n'.join(check)+'\n')
    (directory/'memory-witness-inputs.json').write_text(json.dumps({
        'schema':1,'scope':'Candidate isolated memory-operation witnesses; not full trace proofs.',
        'sourceSha256':sha(source.encode()),'samples':records,'fullStakeProof':False
    },indent=2,sort_keys=True)+'\n')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('directory',type=Path);p.add_argument('svm',type=Path)
    a=p.parse_args();generate(a.directory,a.svm)
