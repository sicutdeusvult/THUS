import ThusFlatHost

/-! Compact, resumable execution. Unlike the terminal fuel runner, zero
segment fuel suspends without consuming the meter. Complete compact state
and host environment cross each boundary. No native result is trusted. -/
namespace ThusCompact
open Svm

inductive FlatSegment (σ : Type) where
  | more (vm : FlatVmState) (env : σ)
  | done (result : FlatOutcome σ)

def runFlatSlice {σ : Type} (p : Program) (h : FlatHandler σ) :
    Nat → FlatVmState → σ → FlatSegment σ
  | 0, s, env => .more s env
  | fuel + 1, s, env =>
    match stepFlat p s with
    | .next s' => runFlatSlice p h fuel s' env
    | .exit s' => .done ⟨.ok (), s', env⟩
    | .fault f s' => .done ⟨.fail f, s', env⟩
    | .syscall key s' =>
      let o := h key s' env
      let vm := { o.vm with cu := min o.vm.cu s'.cu }
      match o.status with
      | .ok () => runFlatSlice p h fuel vm o.env
      | .error e => .done ⟨.error e, vm, o.env⟩

def finishFlat {σ : Type} (p : Program) (h : FlatHandler σ)
    (remaining : Nat) : FlatSegment σ → FlatOutcome σ
  | .more s env => runFlatFuel p h remaining s env
  | .done o => o

theorem finishFlat_slice_eq {σ : Type} (p : Program) (h : FlatHandler σ)
    (fuel remaining : Nat) (s : FlatVmState) (env : σ) :
    finishFlat p h remaining (runFlatSlice p h fuel s env) =
      runFlatFuel p h (fuel + remaining) s env := by
  induction fuel generalizing s env with
  | zero => simp only [runFlatSlice, finishFlat, Nat.zero_add]
  | succ n ih =>
    cases hs : stepFlat p s with
    | next s' =>
      simpa only [runFlatSlice, runFlatFuel, Nat.succ_add, hs] using ih s' env
    | exit s' => simp only [runFlatSlice, runFlatFuel, Nat.succ_add, hs, finishFlat]
    | fault f s' => simp only [runFlatSlice, runFlatFuel, Nat.succ_add, hs, finishFlat]
    | syscall k s' =>
      cases hc : h k s' env with
      | mk status vm env' =>
        cases status with
        | ok u =>
          cases u
          simpa only [runFlatSlice, runFlatFuel, Nat.succ_add, hs, hc] using
            ih {vm with cu := min vm.cu s'.cu} env'
        | error e =>
          simp only [runFlatSlice, runFlatFuel, Nat.succ_add, hs, hc, finishFlat]

theorem resumeFlat_checked {σ : Type} (p : Program) (h : FlatHandler σ)
    (fuel remaining : Nat) (s next : FlatVmState) (env nextEnv : σ)
    (checked : runFlatSlice p h fuel s env = .more next nextEnv) :
    runFlatFuel p h (fuel + remaining) s env =
      runFlatFuel p h remaining next nextEnv := by
  rw [← finishFlat_slice_eq, checked]
  rfl

theorem doneFlat_checked {σ : Type} (p : Program) (h : FlatHandler σ)
    (fuel remaining : Nat) (s : FlatVmState) (env : σ) (o : FlatOutcome σ)
    (checked : runFlatSlice p h fuel s env = .done o) :
    runFlatFuel p h (fuel + remaining) s env = o := by
  rw [← finishFlat_slice_eq, checked]
  rfl

inductive FlatChain {σ : Type} (p : Program) (h : FlatHandler σ) :
    Nat → FlatVmState → σ → FlatOutcome σ → Prop where
  | terminal (n remaining : Nat) (s : FlatVmState) (env : σ) (o : FlatOutcome σ)
      (checked : runFlatSlice p h n s env = .done o) :
      FlatChain p h (n + remaining) s env o
  | checkpoint (n remaining : Nat) (s next : FlatVmState) (env nextEnv : σ)
      (o : FlatOutcome σ)
      (checked : runFlatSlice p h n s env = .more next nextEnv)
      (tail : FlatChain p h remaining next nextEnv o) :
      FlatChain p h (n + remaining) s env o

theorem flatChain_sound {σ : Type} (p : Program) (h : FlatHandler σ)
    (fuel : Nat) (s : FlatVmState) (env : σ) (o : FlatOutcome σ)
    (cert : FlatChain p h fuel s env o) : runFlatFuel p h fuel s env = o := by
  induction cert with
  | terminal n remaining s env o checked =>
    exact doneFlat_checked p h n remaining s env o checked
  | checkpoint n remaining s next env nextEnv o checked tail ih =>
    exact (resumeFlat_checked p h n remaining s next env nextEnv checked).trans ih

/-- Transport a complete compact certificate to the original reference
runner with the actual reference host adapter, not an oracle. -/
theorem flatChain_reference {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel : Nat) (s : FlatVmState) (env : σ) (o : FlatOutcome σ)
    (cert : FlatChain p (referenceHost h) fuel s env o) :
    Svm.runFuel p h fuel s.toRef env = o.toRef :=
  (runReferenceHost_refines p h fuel s env).symm.trans
    (congrArg FlatOutcome.toRef (flatChain_sound p (referenceHost h) fuel s env o cert))

end ThusCompact
