import Solanalib.Runtime.Transfer

/-! THUS Machine: executable research predicates, not a consensus validator.
The runtime bridge concerns successful modeled System instructions. The numerical
checker accepts supplied totals; it does not authenticate their provenance.
Transaction fees, account decoding, deployed bytecode and CPI equivalence are
outside these statements. -/
namespace ThusMachine

open Solanalib.Runtime

def checkConservation (before after : Nat) : Bool :=
  decide (after = before)

theorem conservation_iff (before after : Nat) :
    checkConservation before after = true ↔ after = before := by
  simp [checkConservation]

/-- The runtime model's successful transfer implies our executable balance check. -/
theorem system_transfer_passes {context : SysCtx} {before after : TxState}
    {source destination amount : Nat}
    (executed : sysTransfer context before source destination amount = .ok after) :
    checkConservation before.lamportSum after.lamportSum = true :=
  (conservation_iff _ _).mpr (transfer_preserves_total executed)

/-- Numerical graduation witness: all value is accounted for, and the modeled
Meteora deduction is at most 0.2% of the non-platform portion. -/
abbrev GraduationOK (raised platform meteora locked : Nat) : Prop :=
  platform + meteora + locked = raised ∧
  meteora * 500 ≤ meteora + locked ∧
  (meteora + locked) * 998 ≤ locked * 1000

def checkGraduation (raised platform meteora locked : Nat) : Bool :=
  decide (GraduationOK raised platform meteora locked)

theorem graduation_iff (raised platform meteora locked : Nat) :
    checkGraduation raised platform meteora locked = true ↔
      GraduationOK raised platform meteora locked := by
  simp [checkGraduation]

example : checkConservation 121 121 = true := by decide
example : checkConservation 121 122 = false := by decide
example : checkGraduation 100000 10000 180 89820 = true := by decide
example : checkGraduation 100000 10000 181 89819 = false := by decide
example : checkGraduation 100000 10000 180 89819 = false := by decide

end ThusMachine
