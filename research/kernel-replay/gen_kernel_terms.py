"""Generate concrete Lean terms from already checked, exact Stake evidence.

The generated terms have no opaque axioms and are not proof certificates.
A separate executable checker compares their values to the input bytes and
reference loader before the closed kernel proofs are attempted.
"""
import argparse
import hashlib
import json
from pathlib import Path
from verify import load, require
from deactivate_fixture import fixtures

ELF='3d2d39c596ce8be2d47816b4ee5db9fc759d80fde54b08c930ad0b6daed64c2c'
IMAGE='4918cbd1c0e71eed855214e9822d03d29e1de7defeb4d11faa621633fbad1249'
WORDS='a611e89538f381621b1045a8857126c64f21337e00f23864b5e76f17bd1440a1'
SLOT=469268065
CHUNK=128
# Large inputs become paged buffers (ThusPaged): a binary tree over the byte
# range whose leaves are little-endian Nat pages, written as 1024-byte chunks
# so that no numeric literal is large. The logical ByteArray is the proved
# projection `PBuf.toBytes` of that tree. This changes only how the same
# bytes are written down; the executable link still compares every byte.
PAGED={'programDataBytes':4,'loadedBytes':4}
PAGE_CHUNK=1024
FILES={
    'programBytes':'program-before.bin',
    'programDataBytes':'programdata-before.bin',
    'stakeBefore':'stake-before.bin',
    'stakeAfter':'stake-expected.bin',
    'instructionBytes':'deactivate-instruction.bin',
    'clockBytes':'clock-before.bin',
    'rentBytes':'rent-before.bin',
    'rewardsBytes':'epoch-rewards-before.bin',
    'loadedBytes':'loaded-image.bin',
}
def sha(data):
    return hashlib.sha256(data).hexdigest()
def balanced(parts):
    if not parts:
        raise ValueError('empty term')
    if len(parts)==1:
        return parts[0]
    n=len(parts)//2
    return '('+balanced(parts[:n])+' ++ '+balanced(parts[n:])+')'
def chunks(values, name, element, typ, literal, wrap):
    # The kernel's Array.append uses repeated push on its list representation.
    # Construct one Array from shared List chunks instead. This changes only
    # the representation of the literals, never the expected bytes or words.
    parts=[]; defs=[]; intern={}
    for i in range(0,len(values),CHUNK):
        block=tuple(values[i:i+CHUNK])
        piece=intern.get(block)
        if piece is None:
            piece=name+'Chunk'+str(i//CHUNK)
            intern[block]=piece
            if len(block)>=4 and len(set(block))==1:
                term='List.replicate '+str(len(block))+' '+literal(block[0])
            else:
                term='['+','.join(literal(v) for v in block)+']'
            defs.append('private def '+piece+' : List '+element+' := '+term)
        parts.append(piece)
    require(bool(parts),'empty input: '+name)
    defs.append('def '+name+' : '+typ+' := '+wrap(balanced(parts)))
    return '\n'.join(defs)
def byte_terms(data, name):
    return chunks(data,name,'UInt8','ByteArray',str,
                  lambda source:'ByteArray.mk (Array.mk '+source+')')
def word_terms(values):
    return chunks(values,'linkedWords','UInt64','Array UInt64',hex,
                  lambda source:'Array.mk '+source)
def nat_chunks(data):
    """Little-endian page value as a Lean term with small literals only."""
    values=[int.from_bytes(data[i:i+PAGE_CHUNK],'little') for i in range(0,len(data),PAGE_CHUNK)]
    while values and values[-1]==0:
        values.pop()
    if not values:
        return '0'
    if len(values)==1:
        return hex(values[0])
    return '(ThusFast.natChunks ['+','.join(hex(v) for v in values)+'])'
def page_tree(data, depth):
    """A node splits its span as span/2 and span-span/2, like PTree.toList."""
    if not any(data):
        return '.zero'
    if depth==0:
        return '(.page '+nat_chunks(data)+')'
    half=len(data)//2
    return '(.node '+page_tree(data[:half],depth-1)+'\n  '+page_tree(data[half:],depth-1)+')'
def flatten_tree(data, depth):
    """Independent model of the Lean projection, used only by the tests."""
    if depth==0 or not any(data):
        return bytes(data)
    half=len(data)//2
    return flatten_tree(data[:half],depth-1)+flatten_tree(data[half:],depth-1)
def paged_terms(data, name, depth):
    require(len(data)>0 and flatten_tree(data,depth)==bytes(data),'empty or inconsistent paged input: '+name)
    buf=name[:-5]+'Buf' if name.endswith('Bytes') else name+'Buf'
    return ('def '+buf+' : ThusFast.PBuf :=\n  ⟨'+str(len(data))+', '+str(depth)+', '
            +page_tree(data,depth)+'⟩\n'
            'def '+name+' : ByteArray := '+buf+'.toBytes')
def validate_inputs(svm, raw, layout, elf):
    require(len(elf)==212056 and sha(elf)==ELF,'wrong exact captured ELF')
    i=load(svm/'identity.json')
    require(i['exactPinMatch'] is True and i['commitment']=='finalized'
            and i['sha256']==ELF,'capture evidence mismatch')
    r=load(raw/'raw-differential.json')
    require(r['schema']=='thus-stake-raw-differential-v1' and r['elfSha256']==ELF
            and r['featureSlot']==SLOT and r['captureSlot']==i['contextSlot']
            and r['matchedCases']==2 and r['matchedFeatureFlags']==51 and r['matchedExplicitSysvars']==3
            and r['kernelStakeExecution'] is False,'raw differential evidence mismatch')
    for c,label,cu,status in zip(r['cases'],['authorized','unsigned'],[10972,1479],['success','missing-signature']):
        require(c['case']==label and c['exactBytesMatched'] is True and c['metadataMatched'] is True
                and c['rawOutcome']==status and c['computeCountsEqual'] is True
                and c['svmComputeConsumed']==c['molluskComputeConsumed']==cu,
                'unexpected earlier replay result')
    require(len(r['cases'])==2,'missing replay cases')
    data={name:(svm/path).read_bytes() for name,path in FILES.items()}
    manifest=load(svm/'deactivate-fixture.json')
    require(manifest['elfSha256']==ELF and manifest['captureSlot']==i['contextSlot'],
            'fixture identity mismatch')
    for name,value in fixtures().items():
        require((svm/name).read_bytes()==value,'fixture mismatch: '+name)
    for name,digest in manifest['sha256'].items():
        require(name in set(FILES.values())|{'authority-before.bin'}
                and sha((svm/name).read_bytes())==digest,'input hash mismatch')
    require(data['programDataBytes'][45:]==elf and len(data['programDataBytes'])==212101
            and len(data['programBytes'])==36,'captured loader bytes mismatch')
    require(sha(data['loadedBytes'])==IMAGE and len(data['loadedBytes'])==201056,
            'loaded image differs from earlier verified fixture')
    word_bytes=(svm/'loaded-words.json').read_bytes()
    require(sha(word_bytes)==WORDS,'loaded instruction words differ from earlier verified fixture')
    words=[int(v) for v in json.loads(word_bytes)]
    require(len(words)==23367 and all(0<=v<2**64 for v in words),'invalid loaded words')
    require(layout['schema']==1 and layout['version']==0 and layout['entryPc']==9776
            and layout['textAt']==288 and layout['textCnt']==len(words)
            and layout['textSz']==8*len(words),'unexpected loader layout')
    for field in ('rodataSz','textAt','textOff','textCnt','textSz','entryPc'):
        require(type(layout[field]) is int and 0<=layout[field]<=len(data['loadedBytes']),
                'invalid layout field: '+field)
    require(layout['textAt']+layout['textSz']<=len(data['loadedBytes']) and
            layout['rodataSz']<=len(data['loadedBytes']),'invalid loaded range')
    targets=layout['calldests']
    require(type(targets) is list and all(type(v) is int and 0<=v<len(words) for v in targets),
            'invalid call destinations')
    for i,w in enumerate(words):
        pos=layout['textAt']+8*i
        require(int.from_bytes(data['loadedBytes'][pos:pos+8],'little')==w,'instruction linkage mismatch')
    return data,words

def generate(svm, raw, layout_path, elf_path, output):
    layout=load(layout_path)
    data,words=validate_inputs(svm,raw,layout,elf_path.read_bytes())
    pieces=['import Svm.Exec\nimport ThusHistoricalFeatures\nimport ThusPaged\n',
            'set_option maxRecDepth 16384\nset_option maxHeartbeats 20000000\n',
            'namespace ThusStakeKernel\nopen Svm ThusReplay\n']
    for name,value in data.items():
        if name in PAGED:
            pieces.append(paged_terms(value,name,PAGED[name]))
        else:
            pieces.append(byte_terms(value,name))
    # The instruction words are read from the paged loaded image at the
    # loader's text offset, never written as a second copy. The lookup
    # theorem is the only way the kernel proofs fetch an instruction.
    count=str(len(words)); at=str(layout['textAt'])
    pieces.append('def linkedTextAt : Nat := '+at+'\n'
                  'def linkedTextCnt : Nat := '+count+'\n'
                  'def linkedWords : Array UInt64 :=\n'
                  '  Array.ofFn (n := linkedTextCnt) fun i =>\n'
                  '    UInt64.ofNat (loadedBuf.load (linkedTextAt + 8 * i.val) 8)\n'
                  'theorem linkedWords_get? (pc : Nat) :\n'
                  '    linkedWords[pc]? =\n'
                  '      if pc < linkedTextCnt then\n'
                  '        some (UInt64.ofNat (loadedBuf.load (linkedTextAt + 8 * pc) 8))\n'
                  '      else none := by\n'
                  '  rw [linkedWords, Array.getElem?_ofFn]\n'
                  '  split <;> rfl\n'
                  'theorem linkedWords_size : linkedWords.size = linkedTextCnt := Array.size_ofFn\n'
                  '-- Keep elaboration from unrolling the 23367-entry array when a proof only\n'
                  '-- needs the two lemmas above. The kernel is unaffected by this attribute.\n'
                  'attribute [irreducible] linkedWords')
    targets='['+','.join(map(str,layout['calldests']))+']'
    pieces.append('def linkedLoaded : Elf.Loaded :=\n'
                  '  { version := .v0, image := loadedBytes,\n'
                  +''.join('    '+f+' := '+str(layout[f])+',\n'
                           for f in ('rodataSz','textAt','textOff','textCnt','textSz','entryPc'))
                  +'    calldests := '+targets+' }\n'
                  'def linkedProgram : Program :=\n'
                  '  { linkedLoaded.toProgram historicalFeatures with text := linkedWords }\n'
                  'def linkedReady : ReadyProgram := ⟨linkedLoaded, linkedProgram⟩\n'
                  'end ThusStakeKernel\n')
    source='\n\n'.join(pieces)
    output.write_text(source)
    # Each exact prefix word is independently checked in the kernel.
    # Do not silently adapt the proof to different program instructions.
    require(words[9776:9779]==[0x12bf,0xa1bf,0xffffffc000000107],
            'Stake entrypoint prefix changed')
    (output.parent/'ThusKernelEntry.lean').write_text(
        'import ThusStakeTerms\nnamespace ThusStakeKernel\n'
        +''.join('set_option maxRecDepth 65536 in\nset_option maxHeartbeats 20000000 in\n'
                 f'theorem {name} : linkedWords[{pc}]? = some {hex(words[pc])} := by\n'
                 '  rw [linkedWords_get?]\n  decide +kernel\n'
                 for name,pc in [('kernel_entry_word',9776),('kernel_entry_word_9777',9777),
                                 ('kernel_entry_word_9778',9778)])
        +'end ThusStakeKernel\n')
    result={'schema':1,'scope':'Concrete terms generated from exact checked inputs; not a proof',
            'elfSha256':ELF,'loadedImageSha256':IMAGE,'loadedWordsSha256':WORDS,
            'termSourceSha256':sha(source.encode()),'byteTerms':{k:sha(v) for k,v in data.items()},
            'instructionWords':len(words),'layout':layout}
    (output.parent/'kernel-terms-manifest.json').write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
    print(f'Generated {len(words)} exact instruction words and {sum(map(len,data.values()))} linked bytes.')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('paths',nargs=5,type=Path)
    generate(*p.parse_args().paths)
