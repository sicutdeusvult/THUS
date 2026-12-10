import ThusFarmV2Ledger

/-! UNAPPROVED terminal accounting proposal, not the current runtime.
Fixed recipient authentication, vault identity and atomic execution are
separate future obligations. No changes to the active ledger invariant. -/
namespace ThusFarmUnusedRecovery
open ThusFarmV2Ledger

def Eligible (s : Ledger) (duration now rewardVault : Nat) (closed : Bool) : Prop :=
  closed = false ∧ duration ≤ now ∧ s.principal = 0 ∧ s.reserved = 0 ∧
  s.book = [] ∧ s.free ≤ rewardVault

structure Receipt where
  closed : Bool
  recovered : Nat
  principalVaultAfter : Nat
  rewardVaultAfter : Nat
  treasuryAfter : Nat
  paid : Nat
  freeAfter : Nat

def receipt (s : Ledger) (principalVault rewardVault treasury : Nat) : Receipt :=
  ⟨true, s.free, principalVault, rewardVault - s.free,
    treasury + s.free, s.paid, 0⟩

theorem no_early {s : Ledger} {duration now rewardVault : Nat} {closed : Bool}
    (h : Eligible s duration now rewardVault closed) : duration ≤ now := h.2.1

theorem no_liabilities {s : Ledger} {duration now rewardVault : Nat} {closed : Bool}
    (h : Eligible s duration now rewardVault closed) :
    s.principal = 0 ∧ s.reserved = 0 ∧ s.book = [] :=
  ⟨h.2.2.1, h.2.2.2.1, h.2.2.2.2.1⟩

theorem no_replay {s : Ledger} {duration now rewardVault principalVault treasury : Nat} :
    ¬ Eligible s duration now rewardVault (receipt s principalVault rewardVault treasury).closed := by
  intro h
  have hc : true = false := h.1
  cases hc

theorem preserves_principal (s : Ledger) (principalVault rewardVault treasury : Nat) :
    (receipt s principalVault rewardVault treasury).principalVaultAfter = principalVault := rfl

theorem physical_conservation {s : Ledger} {duration now rewardVault principalVault treasury : Nat}
    {closed : Bool} (h : Eligible s duration now rewardVault closed) :
    (receipt s principalVault rewardVault treasury).rewardVaultAfter +
      (receipt s principalVault rewardVault treasury).treasuryAfter = rewardVault + treasury := by
  have hf := h.2.2.2.2.2
  change rewardVault - s.free + (treasury + s.free) = rewardVault + treasury
  omega

theorem only_credited_free (s : Ledger) (principalVault treasury excess : Nat) :
    (receipt s principalVault (s.free + excess) treasury).recovered = s.free ∧
    (receipt s principalVault (s.free + excess) treasury).rewardVaultAfter = excess := by
  change s.free = s.free ∧ s.free + excess - s.free = excess
  omega

theorem budget_conservation {cap duration budget den : Nat} {s : Ledger}
    {now rewardVault principalVault treasury : Nat} {closed : Bool}
    (hv : Valid cap duration budget den s) (h : Eligible s duration now rewardVault closed) :
    (receipt s principalVault rewardVault treasury).paid +
      (receipt s principalVault rewardVault treasury).recovered = budget := by
  have hb := hv.2.2.2.2.1
  have hr := h.2.2.2.1
  change s.paid + s.free = budget
  omega

theorem fixed_margin_recoverable {s : Ledger} {now rewardVault principalVault treasury : Nat}
    {closed : Bool}
    (hv : Valid 164000000000000 31536000 60000000000000 86400000 s)
    (h : Eligible s 31536000 now rewardVault closed) :
    140000000000 ≤ (receipt s principalVault rewardVault treasury).recovered := by
  have hm := (fixed_campaign_margin hv).2
  have hr := h.2.2.2.1
  change 140000000000 ≤ s.free
  omega

-- Link the runtime's zero-principal gate to an empty active book under
-- the existing aggregate correspondence and positive deposit invariant.
theorem no_positions_of_zero_total (xs : List Entry)
    (positive : ∀ p ∈ xs, 0 < p.amount)
    (zero : totalOf Entry.amount xs = 0) : xs = [] := by
  cases xs with
  | nil => rfl
  | cons p ps =>
    have hp := positive p (by simp)
    change p.amount + totalOf Entry.amount ps = 0 at zero
    exfalso
    omega

theorem zero_principal_empty {cap duration budget den : Nat} {s : Ledger}
    (hv : Valid cap duration budget den s)
    (positive : ∀ p ∈ s.book, 0 < p.amount)
    (hp : s.principal = 0) : s.book = [] := by
  exact no_positions_of_zero_total s.book positive (hv.2.2.1.symm.trans hp)

end ThusFarmUnusedRecovery
