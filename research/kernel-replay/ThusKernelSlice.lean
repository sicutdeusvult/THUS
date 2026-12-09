import Svm.Spec.Sbpf.Vm

/-! A resumable finite execution segment using exactly the reference step
and syscall semantics. Unlike runFuel with fuel zero, a segment suspends
without modifying the meter. No alternative memory or syscall semantics.
This is the composition foundation for later independently proved
checkpoint certificates, not a proof of any native-generated trace. -/
namespace ThusKernelSlice
open Svm

inductive Segment (σ : Type) where
  | more (vm : VmState) (env : σ)
  | done (result : Outcome σ)

def runSlice {σ : Type} (p : Program) (h : SyscallHandler σ) :
    Nat → VmState → σ → Segment σ
  | 0, s, env => .more s env
  | fuel + 1, s, env =>
    match step p s with
    | .next s' => runSlice p h fuel s' env
    | .exit s' => .done (.exit s' env)
    | .fault f s' => .done (.fault f s' env)
    | .syscall key s' =>
      let ⟨status, s'', env'⟩ := h key s' env
      let vm := { s'' with cu := min s''.cu s'.cu }
      match status with
      | .ok () => runSlice p h fuel vm env'
      | .error e => .done ⟨.error e, vm, env'⟩

def finish {σ : Type} (p : Program) (h : SyscallHandler σ)
    (remaining : Nat) : Segment σ → Outcome σ
  | .more s env => runFuel p h remaining s env
  | .done o => o

/-- Exact composition, including the complete memory, registers, meter,
syscall environment, and failure outcome. No equality assumption on a
projection of state and no assumption that syscalls are successful. -/
theorem finish_slice_eq {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel remaining : Nat) (s : VmState) (env : σ) :
    finish p h remaining (runSlice p h fuel s env) =
      runFuel p h (fuel + remaining) s env := by
  induction fuel generalizing s env with
  | zero => simp only [runSlice, finish, Nat.zero_add]
  | succ n ih =>
    cases hs : step p s with
    | next s' =>
      simpa only [runSlice, runFuel, Nat.succ_add, hs] using ih s' env
    | exit s' => simp only [runSlice, runFuel, Nat.succ_add, hs, finish]
    | fault f s' => simp only [runSlice, runFuel, Nat.succ_add, hs, finish]
    | syscall k s' =>
      cases hc : h k s' env with
      | mk status vm env' =>
        cases status with
        | ok u =>
          cases u
          simpa only [runSlice, runFuel, Nat.succ_add, hs, hc] using
            ih {vm with cu := min vm.cu s'.cu} env'
        | error e =>
          simp only [runSlice, runFuel, Nat.succ_add, hs, hc, finish]

/-- A checkpoint must be proved equal as a complete state, not trusted
because a native evaluator emitted it. The theorem connects that equality
to the original bounded interpreter. -/
theorem resume_checked {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel remaining : Nat) (s next : VmState) (env nextEnv : σ)
    (checked : runSlice p h fuel s env = .more next nextEnv) :
    runFuel p h (fuel + remaining) s env =
      runFuel p h remaining next nextEnv := by
  rw [← finish_slice_eq, checked]
  rfl

theorem done_checked {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel remaining : Nat) (s : VmState) (env : σ) (o : Outcome σ)
    (checked : runSlice p h fuel s env = .done o) :
    runFuel p h (fuel + remaining) s env = o := by
  rw [← finish_slice_eq, checked]
  rfl

end ThusKernelSlice
