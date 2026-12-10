#!/usr/bin/env bash
# Separate internal proof experiment. Never substitute native_decide or mark
# resource exhaustion as a successful proof.
set -euo pipefail
pin() {
  python3 - "$bundle/pins.json" "$1" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))[sys.argv[2]])
PY
}

# Run Lean after Lake establishes the search path, with the same worker
# settings that passed the isolated memory witnesses. Preserve existing
# per-module virtual-memory/time limits; measure rather than assume speedup.
bounded_lean() {
  local module=$1 lib=$2 resources=$3
  lake env bash -c '
    set -euo pipefail
    ulimit -v 10485760
    ulimit -c 0
    export LEAN_STACK_SIZE_KB=131072 LEAN_NUM_THREADS=1
    exec /usr/bin/time -v -o "$1" timeout --kill-after=15s 600s \
      lean --threads=1 --tstack=131072 -DElab.async=false -o "$2" "$3"
  ' bash "$resources" "$lib/$module.olean" "$module.lean"
}

if [[ "${1:-}" == --offline ]]; then
  shift
  bundle=$1; svm=$2; raw=$3; work=$4; out=$5; outer_net=$6
  test "$(id -u)" -ne 0
  test "$(readlink /proc/self/ns/net)" != "$outer_net"
  cd "$work/svm"
  test "$(cat lean-toolchain)" = "$(pin toolchain)"
  lean --version | tee "$out/lean-version.txt"
  bash scripts/check_layers.sh
  lake build Svm.Exec Svm.Spec.Mainnet Svm.Test.ExecAudit | tee "$out/upstream-build.txt"
  python3 "$bundle/verify.py" features data/mainnet_features.json Svm/Spec/Features.lean \
    "$bundle/pins.json" ThusHistoricalFeatures.lean
  lib="$PWD/.lake/build/lib/lean"
  lake env lean -o "$lib/ThusHistoricalFeatures.olean" ThusHistoricalFeatures.lean
  cp "$bundle"/ThusExportStakeLayout.lean "$bundle"/ThusStakeKernelModel.lean \
     "$bundle"/ThusCheckStakeTerms.lean "$bundle"/ThusKernelUnsigned.lean \
     "$bundle"/ThusKernelAuthorized.lean "$bundle"/ThusKernelSlice.lean "$bundle"/ThusTraceStake.lean \
     "$bundle"/ThusStakeEntryPrefix.lean "$bundle"/ThusCheckpointChain.lean "$bundle"/ThusCompactBuffer.lean \
     "$bundle"/ThusPaged.lean .
  cp LICENSE "$out/UPSTREAM-LICENSE"
  # Paged buffers: the representation of the two large generated inputs and
  # of the paged interpreter's memory. Generic proofs against the reference
  # ByteArray operations only; built and replayed before any term uses them.
  bounded_lean ThusPaged "$lib" "$out/ThusPaged.resources.txt" \
    2>&1 | tee "$out/paged-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusPaged \
    2>&1 | tee "$out/paged-leanchecker.txt"
  lake env lean --run ThusExportStakeLayout.lean "$svm" "$out/layout.json"
  python3 "$bundle/gen_kernel_terms.py" "$svm" "$raw" "$out/layout.json" \
    "$bundle/observation/stake.so" "$out/ThusStakeTerms.lean"
  cp "$out/ThusStakeTerms.lean" "$out/ThusKernelEntry.lean" .
  # Source elaboration is separate from proof evaluation; both are bounded.
  timeout --kill-after=15s 600s lake env lean -o "$lib/ThusStakeTerms.olean" ThusStakeTerms.lean \
    2>&1 | tee "$out/term-build.txt"
  timeout --kill-after=15s 600s lake env lean -o "$lib/ThusStakeKernelModel.olean" ThusStakeKernelModel.lean \
    2>&1 | tee "$out/model-build.txt"
  lake env leanchecker ThusStakeKernelModel
  timeout --kill-after=15s 300s lake env lean --run ThusCheckStakeTerms.lean "$svm" \
    2>&1 | tee "$out/executable-link.txt"
  grep -Fx 'Executable link passed: exact term bytes, full loaded metadata/text, two preloaded/full entrypoint outcomes.' "$out/executable-link.txt"
  cp ThusHistoricalFeatures.lean ThusStakeKernelModel.lean ThusCheckStakeTerms.lean \
     ThusExportStakeLayout.lean ThusKernelUnsigned.lean ThusKernelAuthorized.lean "$out/"
  # Prove the generic continuation law before trusting any checkpoint.
  lake env lean -o "$lib/ThusKernelSlice.olean" ThusKernelSlice.lean \
    2>&1 | tee "$out/slice-build.txt"
  lake env leanchecker ThusKernelSlice
  cat > ThusSliceAudit.lean <<'LEAN'
import ThusKernelSlice
#print axioms ThusKernelSlice.finish_slice_eq
#print axioms ThusKernelSlice.resume_checked
#print axioms ThusKernelSlice.done_checked
LEAN
  lake env lean ThusSliceAudit.lean | tee "$out/slice-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/slice-axioms.txt" "$out/slice-audit.json" --stage slice
  cp ThusKernelSlice.lean ThusTraceStake.lean ThusSliceAudit.lean "$out/"
  timeout --kill-after=15s 300s lake env lean --run ThusTraceStake.lean "$out" \
    2>&1 | tee "$out/native-checkpoints.txt"
  python3 "$bundle/verify_vm_checkpoints.py" "$out" | tee "$out/native-vm-inventory.txt"
  python3 "$bundle/verify_host_checkpoints.py" "$out" | tee "$out/native-host-inventory.txt"
  cp "$bundle/verify_vm_checkpoints.py" "$bundle/verify_host_checkpoints.py" "$out/"

  # Prove a new compact representation against the unchanged reference
  # ByteArray API, then replay closed memory-operation proof witnesses.
  # These stages cannot substitute for the two full instruction proofs.
  (ulimit -v 10485760; timeout --kill-after=15s 600s lake env lean \
    -o "$lib/ThusCompactBuffer.olean" ThusCompactBuffer.lean) \
    2>&1 | tee "$out/compact-buffer-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusCompactBuffer
  cat > ThusMemoryAudit.lean <<'LEAN'
import ThusCompactBuffer
#print axioms ThusCompact.Buffer.flatten_size
#print axioms ThusCompact.Buffer.size_refines
#print axioms ThusCompact.Buffer.readOption_refines
#print axioms ThusCompact.Buffer.read_refines
#print axioms ThusCompact.Buffer.flatten_write
#print axioms ThusCompact.Buffer.write_refines
#print axioms ThusCompact.Buffer.write_size
#print axioms ThusCompact.Buffer.load_refines
#print axioms ThusCompact.Buffer.store_refines
#print axioms ThusCompact.Buffer.zeros_refines
#print axioms ThusCompact.Buffer.memory_load_refines
#print axioms ThusCompact.Buffer.memory_store_refines
#print axioms ThusCompact.Buffer.load_store_refines
#print axioms ThusCompact.Buffer.large_compact_roundtrip
#print axioms ThusCompact.Buffer.large_reference_roundtrip
LEAN
  lake env lean ThusMemoryAudit.lean | tee "$out/memory-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/memory-axioms.txt" "$out/memory-audit.json" --stage memory
  python3 "$bundle/gen_memory_witness.py" "$out" "$svm"
  cp "$out/ThusStakeMemoryWitnesses.lean" "$out/ThusCheckMemoryTerms.lean" .
  # The pinned 64-bit Lean runtime reserves 1 GiB per thread by default
  # (55069db: src/runtime/thread.cpp). One worker alone did not prevent
  # pthread_create EAGAIN in run 48304840989. Bound both initial and later
  # thread stacks and disable asynchronous elaboration for this module.
  # This is a resource experiment, not a change to theorem statements,
  # proof checking, heartbeat/recursion limits or the 10 GiB/600 s cap.
  echo 'Building isolated memory witnesses (one worker, 128 MiB thread stacks, synchronous elaboration; 10 GiB VM cap).'
  cat /proc/meminfo > "$out/memory-witness-host-meminfo.txt"
  lake env bash -c '
    set -euo pipefail
    ulimit -v 10485760
    ulimit -c 0
    export LEAN_STACK_SIZE_KB=131072 LEAN_NUM_THREADS=1
    {
      ulimit -a
      printf "%s\n" "LEAN_STACK_SIZE_KB=$LEAN_STACK_SIZE_KB" "LEAN_NUM_THREADS=$LEAN_NUM_THREADS"
      cat /proc/self/limits
      for f in /sys/fs/cgroup/pids.current /sys/fs/cgroup/pids.max /sys/fs/cgroup/memory.max; do
        if test -r "$f"; then printf "%s: " "$f"; cat "$f"; fi
      done
    } > "$3"
    exec /usr/bin/time -v -o "$1" timeout --kill-after=15s 600s \
      lean --threads=1 --tstack=131072 -DElab.async=false -o "$2" ThusStakeMemoryWitnesses.lean
  ' bash "$out/ThusStakeMemoryWitnesses.resources.txt" "$lib/ThusStakeMemoryWitnesses.olean" \
    "$out/memory-witness-process-limits.txt" 2>&1 | tee "$out/memory-witness-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusStakeMemoryWitnesses
  cat > ThusMemoryWitnessAudit.lean <<'LEAN'
import ThusStakeMemoryWitnesses
#print axioms ThusStakeMemory.unsigned_load_word
#print axioms ThusStakeMemory.unsigned_load_compact
#print axioms ThusStakeMemory.unsigned_load_reference
#print axioms ThusStakeMemory.unsigned_store_word
#print axioms ThusStakeMemory.unsigned_store_compact
#print axioms ThusStakeMemory.unsigned_store_reference
#print axioms ThusStakeMemory.authorized_load_word
#print axioms ThusStakeMemory.authorized_load_compact
#print axioms ThusStakeMemory.authorized_load_reference
#print axioms ThusStakeMemory.authorized_store_word
#print axioms ThusStakeMemory.authorized_store_compact
#print axioms ThusStakeMemory.authorized_store_reference
LEAN
  lake env lean ThusMemoryWitnessAudit.lean | tee "$out/memory-witness-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/memory-witness-axioms.txt" "$out/memory-witness-audit.json" --stage memory-witness
  timeout --kill-after=15s 300s lake env lean --run ThusCheckMemoryTerms.lean "$out" \
    2>&1 | tee "$out/memory-link.txt"
  grep -Fx 'All compact memory terms match the captured native region bytes.' "$out/memory-link.txt"
  cp ThusCompactBuffer.lean ThusMemoryAudit.lean ThusMemoryWitnessAudit.lean "$out/"
  cp "$bundle/gen_memory_witness.py" "$out/"
  echo 'Compact buffer refinements and four isolated memory operation certificates passed; full trace proof remains mandatory.'
  # Compact flat-region translation and memory correspondence are separate
  # from reachability, input growth, syscalls and the full proof gate.
  cp "$bundle/ThusFlatMemory.lean" .
  bounded_lean ThusFlatMemory "$lib" "$out/ThusFlatMemory.resources.txt" \
    2>&1 | tee "$out/flat-memory-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusFlatMemory \
    2>&1 | tee "$out/flat-memory-leanchecker.txt"
  cat > ThusFlatMemoryAudit.lean <<'LEAN'
import ThusFlatMemory
#print axioms ThusCompact.FlatMemory.translate_refines
#print axioms ThusCompact.FlatMemory.load_refines
#print axioms ThusCompact.FlatMemory.store_refines
#print axioms ThusCompact.FlatMemory.flat_boundaries
#print axioms ThusCompact.FlatMemory.input_boundaries
#print axioms ThusCompact.FlatMemory.compact_stack_store
LEAN
  lake env lean ThusFlatMemoryAudit.lean | tee "$out/flat-memory-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/flat-memory-axioms.txt" "$out/flat-memory-audit.json" --stage flat-memory
  cp ThusFlatMemory.lean ThusFlatMemoryAudit.lean "$out/"
  # Full-state memory-instruction refinement: positive meter, exact
  # fetch/decode, grow/translate/load/store, unchanged failure state.
  # This is a partial stepper; unsupported instructions are not skipped.
  cp "$bundle/ThusFlatAccess.lean" "$bundle/ThusAccessAudit.lean" .
  bounded_lean ThusFlatAccess "$lib" "$out/ThusFlatAccess.resources.txt" \
    2>&1 | tee "$out/access-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusFlatAccess \
    2>&1 | tee "$out/access-leanchecker.txt"
  lake env lean ThusAccessAudit.lean | tee "$out/access-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/access-axioms.txt" "$out/access-audit.json" --stage access
  cp ThusFlatAccess.lean ThusAccessAudit.lean "$out/"
  # Full compact instruction dispatch refinement. Host-call execution
  # and full trace certificates remain separate proof obligations.
  cp "$bundle/ThusFlatStep.lean" "$bundle/ThusStepAudit.lean" .
  bounded_lean ThusFlatStep "$lib" "$out/ThusFlatStep.resources.txt" \
    2>&1 | tee "$out/step-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusFlatStep \
    2>&1 | tee "$out/step-leanchecker.txt"
  lake env lean ThusStepAudit.lean | tee "$out/step-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/step-axioms.txt" "$out/step-audit.json" --stage step
  cp ThusFlatStep.lean ThusStepAudit.lean "$out/"
  # Correctness bridge to the actual reference host and BPF instruction.
  # These proof obligations are independent of closed kernel reduction.
  cp "$bundle/ThusFlatHost.lean" "$bundle/ThusFlatBpf.lean" "$bundle/ThusFlatStakeExecute.lean" "$bundle/ThusHostAudit.lean" .
  cp ThusFlatHost.lean ThusFlatBpf.lean ThusFlatStakeExecute.lean ThusHostAudit.lean "$out/"
  for module in ThusFlatHost ThusFlatBpf ThusFlatStakeExecute; do
    echo "Building host stage: $module"
    bounded_lean "$module" "$lib" "$out/$module.resources.txt" \
      2>&1 | tee "$out/$module-build.txt"
    echo "Independently replaying host stage: $module"
    lake env bash -c 'set -euo pipefail; ulimit -v 10485760; ulimit -c 0; export LEAN_STACK_SIZE_KB=131072 LEAN_NUM_THREADS=1; exec /usr/bin/time -v -o "$1" timeout --kill-after=15s 600s leanchecker "$2"' bash "$out/$module-replay.resources.txt" "$module" \
      2>&1 | tee "$out/$module-leanchecker.txt"
  done
  lake env lean ThusHostAudit.lean | tee "$out/host-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/host-axioms.txt" "$out/host-audit.json" --stage host
  cp "$bundle/ThusFlatSlice.lean" "$bundle/ThusFlatEntryCheckpoint.lean" .
  bounded_lean ThusFlatSlice "$lib" "$out/ThusFlatSlice.resources.txt" \
    2>&1 | tee "$out/flat-slice-build.txt"
  timeout --kill-after=15s 600s lake env leanchecker ThusFlatSlice \
    2>&1 | tee "$out/flat-slice-replay.txt"
  cp ThusFlatSlice.lean ThusFlatEntryCheckpoint.lean "$out/"
  # Paged interpreter, paged host calls and the link to the two original
  # statements. Every theorem is an equality with the unmodified reference
  # definition; nothing here evaluates the Stake program.
  cp "$bundle/ThusFastVm.lean" "$bundle/ThusFastHost.lean" "$bundle/ThusFastStake.lean" \
     "$bundle/ThusFastAudit.lean" "$bundle/ThusFastExport.lean" .
  for module in ThusFastVm ThusFastHost ThusFastStake; do
    echo "Building paged stage: $module"
    bounded_lean "$module" "$lib" "$out/$module.resources.txt" \
      2>&1 | tee "$out/$module-build.txt"
    echo "Independently replaying paged stage: $module"
    timeout --kill-after=15s 600s lake env leanchecker "$module" \
      2>&1 | tee "$out/$module-leanchecker.txt"
  done
  lake env lean ThusFastAudit.lean | tee "$out/fast-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/fast-axioms.txt" "$out/fast-audit.json" --stage fast
  cp ThusPaged.lean ThusFastVm.lean ThusFastHost.lean ThusFastStake.lean ThusFastAudit.lean \
     ThusFastExport.lean "$out/"
  # Native generation of explicit checkpoints and one statement per slice of
  # at most 1000 interpreter steps. The generated modules are untrusted
  # input: each statement is proved by decide +kernel and replayed below.
  # A host call outside the paged host, a non-terminating run or an
  # unexpected input layout stops the generator and fails this job.
  timeout --kill-after=15s 300s lake env lean --run ThusFastExport.lean "$out" 1000 \
    2>&1 | tee "$out/chain-export.txt"
  cp "$out/ThusStakeChainUnsigned.lean" "$out/ThusStakeChainAuthorized.lean" .
  # Keep the existing virtual-memory bound. Record host memory and the
  # actual peak RSS, so the next attempt can isolate lookup vs VM costs.
  cat /proc/meminfo > "$out/host-meminfo.txt"
  (ulimit -a) > "$out/process-limits.txt"
  # Try the entrypoint lookup in its own bounded kernel module.
  # Then check both full witnesses, even if the lookup probe fails: for each
  # fixture the generated slice module first, then the module holding the
  # original statement, which only composes checked slices. Each module has
  # a separate time and virtual-memory bound and an independent replay.
  # A timeout, elaborator failure, wrong result or kernel failure is a
  # failing gate; retain logs for optimization.
  failed=0
  for module in ThusKernelEntry ThusStakeChainUnsigned ThusKernelUnsigned \
      ThusStakeChainAuthorized ThusKernelAuthorized; do
    if bounded_lean "$module" "$lib" "$out/$module.resources.txt" 2>&1 | tee "$out/$module.log"; then
      if timeout --kill-after=15s 600s lake env leanchecker "$module" \
            2>&1 | tee "$out/$module-leanchecker.log"; then
        printf '%s\n' "$module kernel build and independent replay passed" | tee -a "$out/proof-status.txt"
        if [[ "$module" == ThusKernelEntry ]]; then
          cat > ThusEntryAudit.lean <<'LEAN'
import ThusKernelEntry
#print axioms ThusStakeKernel.kernel_entry_word
#print axioms ThusStakeKernel.kernel_entry_word_9777
#print axioms ThusStakeKernel.kernel_entry_word_9778
LEAN
          lake env lean ThusEntryAudit.lean | tee "$out/entry-axioms.txt"
          python3 "$bundle/audit_stake_kernel.py" "$out/entry-axioms.txt" "$out/entry-audit.json" --stage entry
          # Each checkpoint theorem uses reference semantics on complete
          # state with symbolic memory. Do not treat this prefix as full replay.
          lake env lean -o "$lib/ThusCheckpointChain.olean" ThusCheckpointChain.lean \
            2>&1 | tee "$out/chain-build.txt"
          lake env leanchecker ThusCheckpointChain
          bounded_lean ThusStakeEntryPrefix "$lib" "$out/ThusStakeEntryPrefix.resources.txt" \
            2>&1 | tee "$out/prefix-build.txt"
          timeout --kill-after=15s 600s lake env leanchecker ThusStakeEntryPrefix \
            2>&1 | tee "$out/prefix-leanchecker.txt"
          cat > ThusPrefixAudit.lean <<'LEAN'
import ThusStakeEntryPrefix
import ThusCheckpointChain
#print axioms ThusStakeKernel.prefixSteps
#print axioms ThusStakeKernel.linked_entry_prefix
#print axioms ThusStakeKernel.initial_entry_checkpoint
#print axioms ThusStakeKernel.entry_checkpoint_shape
#print axioms ThusStakeKernel.resume_entry_checkpoint
#print axioms ThusKernelSlice.chain_sound
LEAN
          lake env lean ThusPrefixAudit.lean | tee "$out/prefix-axioms.txt"
          python3 "$bundle/audit_stake_kernel.py" "$out/prefix-axioms.txt" "$out/prefix-audit.json" --stage prefix
          cp ThusStakeEntryPrefix.lean ThusCheckpointChain.lean ThusPrefixAudit.lean ThusEntryAudit.lean "$out/"
          bounded_lean ThusFlatEntryCheckpoint "$lib" "$out/ThusFlatEntryCheckpoint.resources.txt" \
            2>&1 | tee "$out/flat-entry-checkpoint-build.txt"
          timeout --kill-after=15s 600s lake env leanchecker ThusFlatEntryCheckpoint \
            2>&1 | tee "$out/flat-entry-checkpoint-replay.txt"
          cat > ThusFlatSliceAudit.lean <<'LEAN'
import ThusFlatEntryCheckpoint
#print axioms ThusCompact.finishFlat_slice_eq
#print axioms ThusCompact.resumeFlat_checked
#print axioms ThusCompact.doneFlat_checked
#print axioms ThusCompact.flatChain_sound
#print axioms ThusCompact.flatChain_reference
#print axioms ThusStakeKernel.flatSlice_refines
#print axioms ThusStakeKernel.linked_flat_entry_checkpoint
LEAN
          lake env lean ThusFlatSliceAudit.lean | tee "$out/flat-slice-axioms.txt"
          python3 "$bundle/audit_stake_kernel.py" "$out/flat-slice-axioms.txt" "$out/flat-slice-audit.json" --stage flat-slice
          cp ThusFlatSliceAudit.lean "$out/"
          echo 'First three linked Stake instruction transitions proved at the reference level; the complete runs are the slice modules below.' | tee -a "$out/proof-status.txt"
        fi
      else
        printf '%s\n' "$module independent replay failed" | tee -a "$out/proof-status.txt"
        failed=1
      fi
    else
      printf '%s\n' "$module kernel build failed or exceeded its resource budget" | tee -a "$out/proof-status.txt"
      failed=1
    fi
  done
  test "$failed" -eq 0
  # Named audit of the generated closed checks and composed runs. The slice
  # theorems are covered transitively through each `run`.
  cat > ThusChainAudit.lean <<'LEAN'
import ThusKernelUnsigned
import ThusKernelAuthorized
#print axioms ThusStakeKernel.Unsigned.init
#print axioms ThusStakeKernel.Unsigned.run
#print axioms ThusStakeKernel.Unsigned.finalOk
#print axioms ThusStakeKernel.Authorized.init
#print axioms ThusStakeKernel.Authorized.run
#print axioms ThusStakeKernel.Authorized.finalOk
LEAN
  lake env lean ThusChainAudit.lean | tee "$out/chain-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/chain-axioms.txt" "$out/chain-audit.json" --stage chain
  cp ThusChainAudit.lean "$out/"
  cat > ThusStakeKernelAudit.lean <<'LEAN'
import ThusKernelUnsigned
import ThusKernelAuthorized
#print axioms ThusStakeKernel.preloaded_refines
#print axioms ThusStakeKernel.linked_words_refine
#print axioms ThusStakeKernel.kernel_unsigned
#print axioms ThusStakeKernel.kernel_authorized
LEAN
  lake env lean ThusStakeKernelAudit.lean | tee "$out/kernel-axioms.txt"
  python3 "$bundle/audit_stake_kernel.py" "$out/kernel-axioms.txt" "$out/kernel-audit.json"
  git diff --exit-code
  cp "$bundle/pins.json" "$bundle/observation/identity.json" "$out/"
  cp "$raw/raw-differential.json" "$svm/deactivate-fixture.json" "$out/"
  printf '%s\n' "Upstream: $(git rev-parse HEAD)" "Lean: $(pin toolchain)" \
    'Two closed kernel proof results for preloaded reference BPF semantics, composed from kernel-checked slices of a paged interpreter proved equal to the reference; ELF loader linkage and agreement with full instruction entrypoint checked executably.' \
    'Synthetic state, historical features, not a historical transaction, universal runtime equivalence or kernel ELF loader proof.' > "$out/BUILD-INFO.txt"
  (cd "$out" && find . -maxdepth 1 -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt && sha256sum --check SHA256SUMS.txt)
  exit 0
fi

bundle=$1; svm=$2; raw=$3; work=$4; out=$5
mkdir -p "$work/home" "$out"
(cd "$svm" && sha256sum --check SHA256SUMS.txt)
(cd "$raw" && sha256sum --check SHA256SUMS.txt)
test "$(stat -c %s "$bundle/observation/stake.so")" -eq "$(pin elfBytes)"
printf '%s  %s\n' "$(pin elfSha256)" "$bundle/observation/stake.so" | sha256sum --check
mkdir "$work/svm"
git init -q "$work/svm"
git -C "$work/svm" -c core.hooksPath=/dev/null remote add origin "$(pin svmRepo)"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
  git -C "$work/svm" -c core.hooksPath=/dev/null fetch --depth=1 origin "$(pin svmCommit)"
git -C "$work/svm" -c core.hooksPath=/dev/null checkout --detach FETCH_HEAD
test "$(git -C "$work/svm" rev-parse HEAD)" = "$(pin svmCommit)"
test "$(cat "$work/svm/lean-toolchain")" = "$(pin toolchain)"
archive="$work/$(pin leanArchive)"
curl --fail --location --silent --show-error --retry 3 --proto '=https' --proto-redir '=https' \
  "https://github.com/leanprover/lean4-nightly/releases/download/nightly-2026-11-17/$(pin leanArchive)" -o "$archive"
test "$(stat -c %s "$archive")" -eq "$(pin leanArchiveBytes)"
printf '%s  %s\n' "$(pin leanArchiveSha256)" "$archive" | sha256sum --check
mkdir "$work/toolchain"
tar --zstd -xf "$archive" -C "$work/toolchain" --strip-components=1
rm "$archive"
test -x "$work/toolchain/bin/lean"
outer_net=$(readlink /proc/self/ns/net)
sudo -n unshare --net --setgid "$(id -g)" --setuid "$(id -u)" -- \
  env -i HOME="$work/home" PATH="$work/toolchain/bin:/usr/bin:/bin" LC_ALL=C \
  bash "$bundle/run-stake-kernel.sh" --offline "$bundle" "$svm" "$raw" "$work" "$out" "$outer_net"
