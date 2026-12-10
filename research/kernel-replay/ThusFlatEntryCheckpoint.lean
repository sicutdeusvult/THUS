import ThusFlatSlice
import ThusStakeEntryPrefix

/-! First actual linked compact checkpoint. Full-state equality to the
reference prefix is proved symbolically, including arbitrary memory and host
environment. This does not certify the remaining Stake trace. -/
namespace ThusStakeKernel
open Svm ThusCompact ThusKernelSlice

def FlatSegment.toRef {σ : Type} : FlatSegment σ → Segment σ
  | .more s env => .more s.toRef env
  | .done o => .done o.toRef

theorem flatSlice_refines {σ : Type} (p : Program) (fh : FlatHandler σ)
    (h : SyscallHandler σ)
    (host : ∀ k s env, (fh k s env).toRef = h k s.toRef env)
    (fuel : Nat) (s : FlatVmState) (env : σ) :
    FlatSegment.toRef (runFlatSlice p fh fuel s env) =
      runSlice p h fuel s.toRef env := by
  induction fuel generalizing s env with
  | zero => rfl
  | succ n ih =>
    have hr := stepFlat_refines p s
    cases hs : stepFlat p s with
    | next s' =>
      rw [hs] at hr
      simpa only [runFlatSlice, runSlice, hs, ← hr, FlatStep.toRef] using ih s' env
    | exit s' =>
      rw [hs] at hr
      simp only [runFlatSlice, runSlice, hs, ← hr, FlatStep.toRef]
      rfl
    | fault f s' =>
      rw [hs] at hr
      simp only [runFlatSlice, runSlice, hs, ← hr, FlatStep.toRef]
      rfl
    | syscall k s' =>
      rw [hs] at hr
      have hh := host k s' env
      cases hc : fh k s' env with
      | mk status vm env' =>
        rw [hc] at hh
        change (⟨status, vm.toRef, env'⟩ : Outcome σ) = h k s'.toRef env at hh
        cases status with
        | ok u =>
          cases u
          have meterEq :
              ({vm with cu := min vm.cu s'.cu} : FlatVmState).toRef =
                {vm.toRef with cu := min vm.toRef.cu s'.toRef.cu} := rfl
          have continuationEq :=
            (ih {vm with cu := min vm.cu s'.cu} env').trans
              (congrArg (fun v => runSlice p h n v env') meterEq)
          simpa only [runFlatSlice, runSlice, hs, ← hr, FlatStep.toRef, hc, ← hh] using
            continuationEq
        | error e =>
          simp only [runFlatSlice, runSlice, hs, ← hr, FlatStep.toRef, hc, ← hh]
          rfl

theorem linked_flat_entry_checkpoint {σ : Type} (h : SyscallHandler σ)
    (s : FlatVmState) (env : σ) (pc : s.toRef.pc = 9776) (meter : s.toRef.cu = 200000) :
    FlatSegment.toRef (runFlatSlice linkedProgram (referenceHost h) 3 s env) =
      .more (entryAfterThree s.toRef) env :=
  (flatSlice_refines linkedProgram (referenceHost h) h (referenceHost_refines h) 3 s env).trans
    (linked_entry_prefix h s.toRef env pc meter)

end ThusStakeKernel
