import ThusFarmBudget

/-! Local policy arithmetic and delay boundary lemmas. Wallet ownership,
account uniqueness, runtime clock and per-position correspondence remain
separate implementation obligations. -/
namespace ThusFarmWalletPolicy

def delta (previous total : Nat) : Nat := total - previous

theorem claim_delta_exact {previous total : Nat} (h : previous ≤ total) :
    previous + delta previous total = total := by
  unfold delta
  omega

theorem claims_telescope {previous middle total : Nat}
    (h₁ : previous ≤ middle) (h₂ : middle ≤ total) :
    delta previous middle + delta middle total = delta previous total := by
  unfold delta
  omega

theorem claim_reservation_exact {cap previous total : Nat}
    (hp : previous ≤ total) (hc : total ≤ cap) :
    (cap - previous) - delta previous total = cap - total := by
  unfold delta
  omega

-- Existing envelope settlement with zero principal reduction and equal
-- accrued and paid scaled numerators. This is the aggregate claim bridge,
-- conditional on the actual ledger's pending/paid correspondence.
theorem claim_preserves {cap rate scaled : Nat} {s : ThusFarmBudget.Meter}
    (h : ThusFarmBudget.Valid cap rate s) (hc : scaled ≤ s.pending) :
    ThusFarmBudget.Valid cap rate (ThusFarmBudget.settle s 0 scaled scaled) := by
  exact ThusFarmBudget.settle_preserves h (Nat.zero_le _) hc (Nat.le_refl _)

theorem claim_reachable {cap rate scaled : Nat} {s : ThusFarmBudget.Meter}
    (h : ThusFarmBudget.Reachable cap rate s) (hc : scaled ≤ s.pending) :
    ThusFarmBudget.Reachable cap rate (ThusFarmBudget.settle s 0 scaled scaled) := by
  exact ThusFarmBudget.Reachable.settle h 0 scaled scaled (Nat.zero_le _) hc (Nat.le_refl _)

def exitReady (requested : Option Nat) (delay now : Nat) : Prop :=
  match requested with
  | none => False
  | some t => t + delay ≤ now

theorem unrequested_exit_rejected (delay now : Nat) :
    ¬ exitReady none delay now := by
  simp [exitReady]

theorem early_exit_rejected {requested delay now : Nat}
    (h : now < requested + delay) : ¬ exitReady (some requested) delay now := by
  change ¬ requested + delay ≤ now
  omega

theorem exit_ready_at_deadline (requested delay : Nat) :
    exitReady (some requested) delay (requested + delay) := by
  simp [exitReady]

theorem exit_ready_after_deadline {requested delay now : Nat}
    (h : requested + delay ≤ now) : exitReady (some requested) delay now := by
  exact h

end ThusFarmWalletPolicy
