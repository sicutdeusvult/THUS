"""Audit only genuine compiled kernel-proof declarations."""
import argparse
import json
from pathlib import Path
import re
from verify import ALLOWED, require
NAMES={'ThusStakeKernel.preloaded_refines','ThusStakeKernel.linked_words_refine',
       'ThusStakeKernel.kernel_unsigned','ThusStakeKernel.kernel_authorized'}
def audit(text):
    found={}
    for line in text.splitlines():
        m=re.fullmatch(r"'(.+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
        if m:
            require(m[1] not in found,'duplicate theorem audit')
            axioms={x.strip() for x in (m[3] or '').split(',') if x.strip()}
            require(axioms<=ALLOWED,'unexpected axiom in '+m[1]+': '+str(sorted(axioms-ALLOWED)))
            found[m[1]]=sorted(axioms)
    require(set(found)==NAMES,'missing or unexpected kernel proof audit targets')
    return {'targets':len(found),'theorems':found,'allowedAxioms':sorted(ALLOWED),
            'scope':'Kernel proof of two closed preloaded model instruction results; executable image/fixture linkage separately checked.',
            'universalRuntimeEquivalence':False,'historicalTransactionProof':False,
            'kernelLoaderProof':False}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('log',type=Path);p.add_argument('output',type=Path)
    a=p.parse_args();result=audit(a.log.read_text())
    a.output.write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
    print('Stake kernel audit: all four named theorem targets passed.')
