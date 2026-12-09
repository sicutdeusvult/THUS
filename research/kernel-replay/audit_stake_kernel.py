"""Audit only genuine compiled kernel-proof declarations."""
import argparse
import json
from pathlib import Path
import re
from verify import ALLOWED, require
NAMES={'ThusStakeKernel.preloaded_refines','ThusStakeKernel.linked_words_refine',
       'ThusStakeKernel.kernel_unsigned','ThusStakeKernel.kernel_authorized'}
SLICE_NAMES={'ThusKernelSlice.finish_slice_eq','ThusKernelSlice.resume_checked','ThusKernelSlice.done_checked'}
ENTRY_NAMES={'ThusStakeKernel.kernel_entry_word','ThusStakeKernel.kernel_entry_word_9777',
             'ThusStakeKernel.kernel_entry_word_9778'}
PREFIX_NAMES={'ThusStakeKernel.prefixSteps','ThusStakeKernel.linked_entry_prefix',
              'ThusStakeKernel.initial_entry_checkpoint','ThusStakeKernel.entry_checkpoint_shape',
              'ThusStakeKernel.resume_entry_checkpoint','ThusKernelSlice.chain_sound'}
def audit(text, names=NAMES):
    found={}
    for line in text.splitlines():
        m=re.fullmatch(r"'(.+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
        if m:
            require(m[1] not in found,'duplicate theorem audit')
            axioms={x.strip() for x in (m[3] or '').split(',') if x.strip()}
            require(axioms<=ALLOWED,'unexpected axiom in '+m[1]+': '+str(sorted(axioms-ALLOWED)))
            found[m[1]]=sorted(axioms)
    require(set(found)==names,'missing or unexpected kernel proof audit targets')
    return {'targets':len(found),'theorems':found,'allowedAxioms':sorted(ALLOWED),
            'scope':('Kernel proof of two closed preloaded model instruction results; executable image/fixture linkage separately checked.' if names==NAMES else
                     'Generic segment composition proofs only; no concrete Stake execution proved.' if names==SLICE_NAMES else
                     'Closed entrypoint word lookups only; no Stake execution proved.' if names==ENTRY_NAMES else
                     'First three linked Stake instructions and generic certificate composition only; remaining execution not proved.'),
            'universalRuntimeEquivalence':False,'historicalTransactionProof':False,
            'kernelLoaderProof':False}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('log',type=Path);p.add_argument('output',type=Path)
    p.add_argument('--stage',choices=('full','slice','entry','prefix'),default='full')
    a=p.parse_args();names={'full':NAMES,'slice':SLICE_NAMES,'entry':ENTRY_NAMES,'prefix':PREFIX_NAMES}[a.stage]
    result=audit(a.log.read_text(),names)
    a.output.write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
    print(f'Stake kernel audit ({a.stage}): {len(names)} named theorem targets passed.')
