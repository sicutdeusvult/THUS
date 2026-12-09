import ThusMachine

/-! Deterministic replay of selected System transfer instructions in the pinned
Solanalib runtime model. This is not a transaction-admission, fee, signature,
rent, CPI or sBPF simulator. The fixed two-account state is synthetic.
Rollback below is a local reporting policy, not a proof of Solana commit semantics. -/
namespace ThusSimulator

open Solanalib.Runtime

structure TransferStep where
  reverse : Bool
  amount : Nat
  signed : Bool
  sourceWritable : Bool
  destinationWritable : Bool
  deriving Repr

def stepContext (state : TxState) (step : TransferStep) : SysCtx :=
  { ts := state
    f := { programIdx := 2
           accounts := [
             ⟨if step.reverse then 1 else 0, step.signed, step.sourceWritable⟩,
             ⟨if step.reverse then 0 else 1, false, step.destinationWritable⟩]
           data := [] }
    release := .agave_4_3_2 }

def executeStep (state : TxState) (step : TransferStep) : Except InstrError TxState :=
  sysTransfer (stepContext state step) state 0 1 step.amount

theorem step_conserves {before after : TxState} {step : TransferStep}
    (executed : executeStep before step = .ok after) :
    after.lamportSum = before.lamportSum := by
  unfold executeStep at executed
  exact transfer_preserves_total executed

theorem unsigned_step_rejected (state : TxState) (reverse : Bool) (amount : Nat)
    (sourceWritable destinationWritable : Bool) :
    executeStep state ⟨reverse, amount, false, sourceWritable, destinationWritable⟩ =
      .error .MissingRequiredSignature := by
  rfl

/-- Success contains the post-state of every step and the final state.
The first failure records its zero-based index and runtime error, with no
successful committed state. Each next step uses the full preceding state. -/
def replayAt : TxState → Nat → List TransferStep →
    Except (Nat × InstrError) (List TxState × TxState)
  | state, _, [] => .ok ([], state)
  | state, index, step :: rest =>
    match executeStep state step with
    | .error e => .error (index, e)
    | .ok next =>
      match replayAt next (index + 1) rest with
      | .error e => .error e
      | .ok (trace, last) => .ok (next :: trace, last)

theorem replay_conserves (steps : List TransferStep) (before : TxState) (index : Nat)
    (trace : List TxState) (after : TxState)
    (executed : replayAt before index steps = .ok (trace, after)) :
    after.lamportSum = before.lamportSum := by
  induction steps generalizing before index trace with
  | nil =>
    have pairEq : ([], before) = (trace, after) := Except.ok.inj executed
    exact congrArg (fun p : List TxState × TxState => p.2.lamportSum) pairEq.symm
  | cons step rest ih =>
    cases hs : executeStep before step with
    | error err =>
      simp [replayAt, hs] at executed
    | ok next =>
      cases hr : replayAt next (index + 1) rest with
      | error err =>
        simp [replayAt, hs, hr] at executed
      | ok pair =>
        rcases pair with ⟨suffix, last⟩
        have pairEq : (next :: suffix, last) = (trace, after) := by
          have resultEq : (Except.ok (next :: suffix, last) : Except (Nat × InstrError) (List TxState × TxState)) = .ok (trace, after) := by
            simpa only [replayAt, hs, hr] using executed
          exact Except.ok.inj resultEq
        have lastEq : last = after := congrArg Prod.snd pairEq
        subst after
        exact (ih next (index + 1) suffix hr).trans (step_conserves hs)

/-- Atomic presentation of the synthetic scenario: failed replays return the
original input state, never a successful prefix. This is intentionally a
reporting rule, not runtime transaction rollback equivalence. -/
def visibleFinal (before : TxState) (steps : List TransferStep) : TxState :=
  match replayAt before 0 steps with
  | .ok (_, after) => after
  | .error _ => before

theorem failed_replay_retains_initial (before : TxState) (steps : List TransferStep)
    (failure : Nat × InstrError)
    (rejected : replayAt before 0 steps = .error failure) :
    visibleFinal before steps = before := by
  simp [visibleFinal, rejected]

end ThusSimulator
