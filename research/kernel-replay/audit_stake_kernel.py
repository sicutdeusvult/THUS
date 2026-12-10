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
MEMORY_NAMES={'ThusCompact.Buffer.flatten_size','ThusCompact.Buffer.size_refines','ThusCompact.Buffer.readOption_refines','ThusCompact.Buffer.read_refines','ThusCompact.Buffer.flatten_write','ThusCompact.Buffer.write_refines','ThusCompact.Buffer.write_size','ThusCompact.Buffer.load_refines','ThusCompact.Buffer.store_refines','ThusCompact.Buffer.zeros_refines','ThusCompact.Buffer.memory_load_refines','ThusCompact.Buffer.memory_store_refines','ThusCompact.Buffer.load_store_refines','ThusCompact.Buffer.large_compact_roundtrip','ThusCompact.Buffer.large_reference_roundtrip'}
MEMORY_WITNESS_NAMES={'ThusStakeMemory.unsigned_load_word','ThusStakeMemory.unsigned_load_compact','ThusStakeMemory.unsigned_load_reference','ThusStakeMemory.unsigned_store_word','ThusStakeMemory.unsigned_store_compact','ThusStakeMemory.unsigned_store_reference','ThusStakeMemory.authorized_load_word','ThusStakeMemory.authorized_load_compact','ThusStakeMemory.authorized_load_reference','ThusStakeMemory.authorized_store_word','ThusStakeMemory.authorized_store_compact','ThusStakeMemory.authorized_store_reference'}
FLAT_MEMORY_NAMES={'ThusCompact.FlatMemory.translate_refines','ThusCompact.FlatMemory.load_refines','ThusCompact.FlatMemory.store_refines','ThusCompact.FlatMemory.flat_boundaries','ThusCompact.FlatMemory.input_boundaries','ThusCompact.FlatMemory.compact_stack_store'}
ACCESS_NAMES={'ThusCompact.FlatMemory.grow_preserves_flat','ThusCompact.FlatMemory.grow_refines','ThusCompact.execLoad_refines','ThusCompact.execStore_refines','ThusCompact.withCu_refines','ThusCompact.stepLoad_refines','ThusCompact.stepStore_refines','ThusCompact.stepAccess_sound','ThusCompact.compact_roundtrip','ThusCompact.readonly_fault','ThusCompact.unsupported_is_none'}
STEP_NAMES={'ThusCompact.pushFrame_memory','ThusCompact.control_memory','ThusCompact.execControl_refines','ThusCompact.execFlat_refines','ThusCompact.flatWithCu_refines','ThusCompact.stepFlat_refines','ThusCompact.mixed_witness','ThusCompact.dispatch_witness','ThusCompact.branch_witness','ThusCompact.runFlatFuel_refines','ThusCompact.flatNoSyscalls_refines','ThusCompact.runner_mixed_witness','ThusCompact.runner_host_witness','ThusCompact.runner_host_failure_witness'}
HOST_NAMES={'ThusCompact.Buffer.ofBytes_refines','ThusCompact.Buffer.repack_refines','ThusCompact.FlatMemory.repack_refines','ThusCompact.FlatVmState.repack_refines','ThusCompact.referenceHost_refines','ThusCompact.runReferenceHost_refines','ThusCompact.flatInitialMemory_refines','ThusCompact.initFlat_refines','ThusCompact.runInitializedFlat_refines','ThusStakeKernel.bpfExecuteFlat_refines','ThusStakeKernel.executeLinkedFlat_refines','ThusStakeKernel.witnessFlat_refines'}
FLAT_SLICE_NAMES={'ThusCompact.finishFlat_slice_eq','ThusCompact.resumeFlat_checked','ThusCompact.doneFlat_checked','ThusCompact.flatChain_sound','ThusCompact.flatChain_reference','ThusStakeKernel.flatSlice_refines','ThusStakeKernel.linked_flat_entry_checkpoint'}
FAST_NAMES={'ThusFast.PBuf.read_refines','ThusFast.PBuf.write_refines','ThusFast.PBuf.load_refines','ThusFast.PBuf.store_refines','ThusFast.PBuf.load_eq','ThusFast.PBuf.slice_refines','ThusFast.PBuf.blit_refines','ThusFast.PBuf.ofBytes_refines','ThusFast.FMem.translate_refines','ThusFast.FMem.load_refines','ThusFast.FMem.store_refines','ThusFast.FMem.grow_refines','ThusFast.FMem.readBytes_refines','ThusFast.FMem.writeBytes_refines','ThusFast.execFast_refines','ThusFast.stepFast_refines','ThusFast.runSliceRO_sound','ThusFast.resume_fast','ThusFast.done_fast','ThusFast.translateMut_single','ThusFast.sim_memcpy','ThusFast.sim_memset','ThusFast.sim_log','ThusFast.sim_getClock','ThusFast.sim_getEpochRewards','ThusFast.fastByName_sound','ThusFast.fastHost_sound','ThusStakeKernel.stakeFp_linked','ThusStakeKernel.stake_resume','ThusStakeKernel.stake_done','ThusStakeKernel.stakeInit_refines','ThusStakeKernel.bpfExecute_of_run','ThusStakeKernel.executeLinked_eq','ThusStakeKernel.abiV1StepFast_eq','ThusStakeKernel.deserializeFast_eq','ThusStakeKernel.bufferAfter_single','ThusStakeKernel.bpfReturn_fast','ThusStakeKernel.witness_of_run'}
CHAIN_NAMES={'ThusStakeKernel.Unsigned.init','ThusStakeKernel.Unsigned.run','ThusStakeKernel.Unsigned.finalOk','ThusStakeKernel.Authorized.init','ThusStakeKernel.Authorized.run','ThusStakeKernel.Authorized.finalOk'}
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
                     'First three linked Stake instructions and generic certificate composition only; remaining execution not proved.' if names==PREFIX_NAMES else
                     'Generic compact memory refinements and large synthetic buffer example; no full VM equivalence.' if names==MEMORY_NAMES else
                     'Compact flat-region translation and load/store correspondence, reference input regions retained; no growth or complete VM proof.' if names==FLAT_MEMORY_NAMES else
                     'Four isolated native-selected memory-operation witnesses and exact word checks; no complete state chain or reachability proof.' if names==MEMORY_WITNESS_NAMES else
                     'Complete-state refinement of supported load/store VM steps, using reference input growth; no complete VM or Stake trace proof.' if names==ACCESS_NAMES else
                     'Compact instruction and conditional bounded-runner refinement with synthetic witnesses; actual host syscall correspondence and full Stake traces remain unproved.' if names==STEP_NAMES else
                     'Compact segment composition and projected linked three-instruction checkpoint only; no complete Stake trace proved.' if names==FLAT_SLICE_NAMES else
                     'Generic refinement of the paged interpreter, the five paged host calls and the executor/writeback bridges to the unmodified reference; no Stake execution is evaluated by these theorems.' if names==FAST_NAMES else
                     'Closed setup check, composed reference run and closed outcome check for each fixture, from generated checkpoints proved by kernel evaluation; the two original statements are audited separately.' if names==CHAIN_NAMES else
                     'Exact conservative reference-host adapter and complete BPF instruction/witness equivalence; closed kernel outcomes and efficient compact syscall implementation remain unproved.'),
            'universalRuntimeEquivalence':False,'historicalTransactionProof':False,
            'kernelLoaderProof':False}
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('log',type=Path);p.add_argument('output',type=Path)
    p.add_argument('--stage',choices=('full','slice','entry','prefix','memory','memory-witness','flat-memory','access','step','host','flat-slice','fast','chain'),default='full')
    a=p.parse_args();names={'full':NAMES,'slice':SLICE_NAMES,'entry':ENTRY_NAMES,'prefix':PREFIX_NAMES,'memory':MEMORY_NAMES,'memory-witness':MEMORY_WITNESS_NAMES,'flat-memory':FLAT_MEMORY_NAMES,'access':ACCESS_NAMES,'step':STEP_NAMES,'host':HOST_NAMES,'flat-slice':FLAT_SLICE_NAMES,'fast':FAST_NAMES,'chain':CHAIN_NAMES}[a.stage]
    result=audit(a.log.read_text(),names)
    a.output.write_text(json.dumps(result,indent=2,sort_keys=True)+'\n')
    print(f'Stake kernel audit ({a.stage}): {len(names)} named theorem targets passed.')
