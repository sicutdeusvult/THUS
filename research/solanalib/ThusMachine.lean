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


/-! Fee witness checker for the constant-basis-point arithmetic specified in
THUS's production Thus/Fee.lean (ceil fee, floor protocol/referral allocations).
This is a numerical relation, not a proof of a deployed swap or dynamic fee path. -/
abbrev FeeOK (gross bps net trading protocol referral : Nat) (named : Bool) : Prop :=
  bps ≤ 10000 ∧
  net + trading + protocol + referral = gross ∧
  trading + protocol + referral = (gross * bps + 9999) / 10000 ∧
  protocol + referral = (trading + protocol + referral) * 20 / 100 ∧
  referral = (if named then (protocol + referral) * 20 / 100 else 0)

def checkFee (gross bps net trading protocol referral : Nat) (named : Bool) : Bool :=
  decide (FeeOK gross bps net trading protocol referral named)

theorem fee_check_iff (gross bps net trading protocol referral : Nat) (named : Bool) :
    checkFee gross bps net trading protocol referral named = true ↔
      FeeOK gross bps net trading protocol referral named := by
  simp [checkFee]

theorem fee_check_conserves {gross bps net trading protocol referral : Nat} {named : Bool}
    (accepted : checkFee gross bps net trading protocol referral named = true) :
    net + trading + protocol + referral = gross :=
  ((fee_check_iff _ _ _ _ _ _ _).mp accepted).2.1

theorem fee_check_rounding {gross bps net trading protocol referral : Nat} {named : Bool}
    (accepted : checkFee gross bps net trading protocol referral named = true) :
    gross * bps ≤ (trading + protocol + referral) * 10000 ∧
    (trading + protocol + referral) * 10000 < gross * bps + 10000 := by
  have total := ((fee_check_iff _ _ _ _ _ _ _).mp accepted).2.2.1
  constructor <;> omega

/-! A concrete executable boundary over the official runtime model. The fixed
account layout follows Solanalib's CheckedTransfer example (Solanalib
contributors, Apache-2.0, pinned source in README). Both synthetic accounts
are System-owned, empty-data, nonexecutable, distinct addresses. This calls
sysTransfer directly, not transaction admission, decoding, rent or commit. -/
def transferState (sourceBalance destinationBalance : Nat) : TxState where
  keys := [.ofNat 1, .ofNat 2, Ids.systemProgram]
  accts := [
    ⟨sourceBalance, [], Ids.systemProgram, false, 0⟩,
    ⟨destinationBalance, [], Ids.systemProgram, false, 0⟩,
    ⟨1, [], Ids.nativeLoader, true, 0⟩]
  lamportsDelta := 0
  resizeDelta := 0
  stack := []
  trace := []
  returnData := (Ids.systemProgram, [])
  topIndex := 0

def transferContext (before : TxState) (signed sourceWritable destinationWritable : Bool) :
    SysCtx :=
  { ts := before
    f := { programIdx := 2
           accounts := [⟨0, signed, sourceWritable⟩, ⟨1, false, destinationWritable⟩]
           data := [] }
    release := .agave_4_3_2 }

def modeledTransfer (sourceBalance destinationBalance amount : Nat)
    (signed sourceWritable destinationWritable : Bool) : Except InstrError TxState :=
  let before := transferState sourceBalance destinationBalance
  sysTransfer (transferContext before signed sourceWritable destinationWritable) before 0 1 amount

theorem modeled_transfer_conserves {sourceBalance destinationBalance amount : Nat}
    {signed sourceWritable destinationWritable : Bool} {after : TxState}
    (executed : modeledTransfer sourceBalance destinationBalance amount signed
      sourceWritable destinationWritable = .ok after) :
    checkConservation (transferState sourceBalance destinationBalance).lamportSum
      after.lamportSum = true := by
  unfold modeledTransfer at executed
  exact system_transfer_passes executed

theorem modeled_transfer_unsigned_rejected (sourceBalance destinationBalance amount : Nat)
    (sourceWritable destinationWritable : Bool) :
    modeledTransfer sourceBalance destinationBalance amount false sourceWritable
      destinationWritable = .error .MissingRequiredSignature := by
  rfl

example : checkFee 1001 300 970 25 5 1 true = true := by decide
example : checkFee 1001 300 970 25 6 0 false = true := by decide
example : checkFee 1001 300 971 24 5 1 true = false := by decide
example : checkFee 1 1 0 1 0 0 false = true := by decide

end ThusMachine
