import ThusKernelSlice

/-! A proof-carrying complete continuation chain. Each boundary must have a
proof of equality of the *whole* Segment result. Native PC/compute summaries
cannot construct this proposition. The final theorem composes those equalities
without unfolding prior execution. -/
namespace ThusKernelSlice
open Svm

inductive Chain {σ : Type} (p : Program) (h : SyscallHandler σ) :
    Nat → VmState → σ → Outcome σ → Prop where
  | terminal (n remaining : Nat) (s : VmState) (env : σ) (o : Outcome σ)
      (checked : runSlice p h n s env = .done o) :
      Chain p h (n + remaining) s env o
  | checkpoint (n remaining : Nat) (s next : VmState) (env nextEnv : σ) (o : Outcome σ)
      (checked : runSlice p h n s env = .more next nextEnv)
      (tail : Chain p h remaining next nextEnv o) :
      Chain p h (n + remaining) s env o

theorem chain_sound {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel : Nat) (s : VmState) (env : σ) (o : Outcome σ)
    (cert : Chain p h fuel s env o) : runFuel p h fuel s env = o := by
  induction cert with
  | terminal n remaining s env o checked =>
    exact done_checked p h n remaining s env o checked
  | checkpoint n remaining s next env nextEnv o checked tail ih =>
    exact (resume_checked p h n remaining s next env nextEnv checked).trans ih

end ThusKernelSlice
