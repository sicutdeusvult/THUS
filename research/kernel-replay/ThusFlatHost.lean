import ThusFlatStep

/-! Exact reference-host bridge. Retain the compact backing when the
reference host returns identical region bytes; otherwise reify its entire
returned buffer. This is a conservative correctness adapter, not yet a
kernel-efficient implementation of individual syscalls. It does not
replace or trust any native syscall result. -/
namespace ThusCompact
open Svm

namespace Buffer
def ofBytes (b : ByteArray) : Buffer := .leaf b.data.toList

theorem ofBytes_refines (b : ByteArray) : (ofBytes b).toBytes = b := by
  cases b
  rfl

def repack (before : Buffer) (b : ByteArray) : Buffer :=
  if before.toBytes = b then before else ofBytes b

theorem repack_refines (before : Buffer) (b : ByteArray) :
    (before.repack b).toBytes = b := by
  unfold repack
  by_cases h : before.toBytes = b
  · rw [ite_eq_left h]
    exact h
  · rw [ite_eq_right h]
    exact ofBytes_refines b
end Buffer

def FlatMemory.repack (before : FlatMemory) (m : Memory) : FlatMemory :=
  { rodata := before.rodata.repack m.rodata,
    stack := before.stack.repack m.stack,
    heap := before.heap.repack m.heap,
    input := m.input, resizeDelta := m.resizeDelta }

theorem FlatMemory.repack_refines (before : FlatMemory) (m : Memory) :
    (before.repack m).toMemory = m := by
  cases m
  simp only [FlatMemory.repack, FlatMemory.toMemory, Buffer.repack_refines]

def FlatVmState.repack (before : FlatVmState) (s : VmState) : FlatVmState :=
  { machine := { reg := s.reg, pc := s.pc, frames := s.frames,
                 mem := before.machine.mem.repack s.mem }
    cu := s.cu }

theorem FlatVmState.repack_refines (before : FlatVmState) (s : VmState) :
    (before.repack s).toRef = s := by
  cases s with
  | mk m cu =>
    cases m
    simp only [FlatVmState.repack, FlatVmState.toRef, FlatMachine.toMachine,
      FlatMemory.repack_refines]

/-- Run the actual reference handler, keeping every field of its outcome.
The reification proof is uniform, including for errors and modelling gaps. -/
def referenceHost {σ : Type} (h : SyscallHandler σ) : FlatHandler σ :=
  fun key s env =>
    let o := h key s.toRef env
    ⟨o.status, s.repack o.vm, o.env⟩

theorem referenceHost_refines {σ : Type} (h : SyscallHandler σ)
    (key : U32) (s : FlatVmState) (env : σ) :
    (referenceHost h key s env).toRef = h key s.toRef env := by
  simp only [referenceHost, FlatOutcome.toRef, FlatVmState.repack_refines]

theorem runReferenceHost_refines {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel : Nat) (s : FlatVmState) (env : σ) :
    (runFlatFuel p (referenceHost h) fuel s env).toRef =
      Svm.runFuel p h fuel s.toRef env :=
  runFlatFuel_refines p (referenceHost h) h (referenceHost_refines h) fuel s env

/-- Preserve the exact initial memory but keep the zero regions compact. -/
def flatInitialMemory (rodata : ByteArray) (heapSize : Nat)
    (input : Array InputRegion) (delta : Int) : FlatMemory :=
  { rodata := Buffer.ofBytes rodata, stack := .fill stackMax 0,
    heap := .fill heapSize 0, input, resizeDelta := delta }

theorem flatInitialMemory_refines (rodata : ByteArray) (heapSize : Nat)
    (input : Array InputRegion) (delta : Int) :
    (flatInitialMemory rodata heapSize input delta).toMemory =
      { rodata, stack := Bytes.zeros stackMax, heap := Bytes.zeros heapSize,
        input, resizeDelta := delta } := by
  simp only [flatInitialMemory, FlatMemory.toMemory, Buffer.ofBytes_refines,
    Buffer.zeros_refines]

def initFlat (p : Program) (cu : Nat) (mem : FlatMemory) (r2 : U64) : FlatVmState :=
  let shadow := p.initState cu Memory.empty r2
  { machine := { reg := shadow.reg, pc := shadow.pc, frames := shadow.frames, mem }
    cu := shadow.cu }

theorem initFlat_refines (p : Program) (cu : Nat) (mem : FlatMemory) (r2 : U64) :
    (initFlat p cu mem r2).toRef = p.initState cu mem.toMemory r2 := rfl

def runInitializedFlat {σ : Type} (p : Program) (h : SyscallHandler σ)
    (cu : Nat) (rodata : ByteArray) (heapSize : Nat)
    (input : Array InputRegion) (delta : Int) (r2 : U64) (env : σ) : Outcome σ :=
  let s := initFlat p cu (flatInitialMemory rodata heapSize input delta) r2
  (runFlatFuel p (referenceHost h) (cu+1) s env).toRef

theorem runInitializedFlat_refines {σ : Type} (p : Program) (h : SyscallHandler σ)
    (cu : Nat) (rodata : ByteArray) (heapSize : Nat)
    (input : Array InputRegion) (delta : Int) (r2 : U64) (env : σ) :
    runInitializedFlat p h cu rodata heapSize input delta r2 env =
      Svm.run p h (p.initState cu
        { rodata, stack := Bytes.zeros stackMax, heap := Bytes.zeros heapSize,
          input, resizeDelta := delta } r2) env := by
  -- The remaining fuel expressions differ only by the initial state's
  -- compute-meter projection. Reduce that projection definitionally.
  simp only [runInitializedFlat, runReferenceHost_refines, initFlat_refines,
    flatInitialMemory_refines, Svm.run] <;> rfl

end ThusCompact
