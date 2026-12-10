import ThusFarm

/-! Abstract time-integrated reward envelope for a capped campaign.
No actual SPL state, account authentication or calendar/slot mapping.
The outstanding principal cap must be enforced at admission; settlement
must refine the aggregate accrued numerator (including rounding).
This file does not establish that the current Farm implementation
implements this new policy. -/
namespace ThusFarmBudget

structure Meter where
  elapsed : Nat
  principal : Nat
  exposure : Nat
  settled : Nat
  pending : Nat

def initial : Meter := ⟨0, 0, 0, 0, 0⟩

def advance (rate : Nat) (s : Meter) (dt : Nat) : Meter :=
  ⟨s.elapsed + dt, s.principal, s.exposure + s.principal * dt,
    s.settled, s.pending + s.principal * dt * rate⟩

def deposit (s : Meter) (amount : Nat) : Meter :=
  { s with principal := s.principal + amount }

def settle (s : Meter) (amount accrued payoutScaled : Nat) : Meter :=
  ⟨s.elapsed, s.principal - amount, s.exposure,
    s.settled + payoutScaled, s.pending - accrued⟩

def Valid (cap rate : Nat) (s : Meter) : Prop :=
  s.principal ≤ cap ∧ s.exposure ≤ cap * s.elapsed ∧
  s.settled + s.pending ≤ s.exposure * rate

theorem initial_valid (cap rate : Nat) : Valid cap rate initial := by
  simp [Valid, initial]

theorem advance_preserves {cap rate : Nat} {s : Meter}
    (h : Valid cap rate s) (dt : Nat) : Valid cap rate (advance rate s dt) := by
  rcases h with ⟨hp, he, ha⟩
  refine ⟨hp, ?_, ?_⟩
  · change s.exposure + s.principal * dt ≤ cap * (s.elapsed + dt)
    rw [Nat.mul_add]
    exact Nat.add_le_add he (Nat.mul_le_mul_right dt hp)
  · change s.settled + (s.pending + s.principal * dt * rate) ≤
      (s.exposure + s.principal * dt) * rate
    rw [Nat.add_mul]
    omega

theorem deposit_preserves {cap rate : Nat} {s : Meter} {amount : Nat}
    (h : Valid cap rate s) (hc : s.principal + amount ≤ cap) :
    Valid cap rate (deposit s amount) := by
  exact ⟨hc, h.2.1, h.2.2⟩

theorem settle_preserves {cap rate : Nat} {s : Meter} {amount accrued paid : Nat}
    (h : Valid cap rate s) (ha : amount ≤ s.principal)
    (hc : accrued ≤ s.pending) (hr : paid ≤ accrued) :
    Valid cap rate (settle s amount accrued paid) := by
  rcases h with ⟨hp, he, hs⟩
  refine ⟨Nat.le_trans (Nat.sub_le _ _) hp, he, ?_⟩
  change s.settled + paid + (s.pending - accrued) ≤ s.exposure * rate
  omega

inductive Reachable (cap rate : Nat) : Meter → Prop where
  | initial : Reachable cap rate ThusFarmBudget.initial
  | advance {s : Meter} (h : Reachable cap rate s) (dt : Nat) :
      Reachable cap rate (ThusFarmBudget.advance rate s dt)
  | deposit {s : Meter} (h : Reachable cap rate s) (amount : Nat)
      (hc : s.principal + amount ≤ cap) :
      Reachable cap rate (ThusFarmBudget.deposit s amount)
  | settle {s : Meter} (h : Reachable cap rate s) (amount accrued paid : Nat)
      (ha : amount ≤ s.principal) (hc : accrued ≤ s.pending) (hr : paid ≤ accrued) :
      Reachable cap rate (ThusFarmBudget.settle s amount accrued paid)

theorem reachable_valid {cap rate : Nat} {s : Meter} (h : Reachable cap rate s) :
    Valid cap rate s := by
  induction h with
  | initial => exact initial_valid cap rate
  | advance _ dt ih => exact advance_preserves ih dt
  | deposit _ _ hc ih => exact deposit_preserves ih hc
  | settle _ _ _ _ ha hc hr ih => exact settle_preserves ih ha hc hr

theorem payout_envelope {cap rate : Nat} {s : Meter} (h : Reachable cap rate s) :
    s.settled ≤ cap * s.elapsed * rate := by
  rcases reachable_valid h with ⟨_, he, hs⟩
  exact Nat.le_trans (by omega) (Nat.mul_le_mul_right rate he)

-- 'settled' is the sum of actual reward payouts multiplied by the
-- denominator. The next theorem requires that exact correspondence.
theorem paid_within_budget {cap rate duration budget den paid : Nat} {s : Meter}
    (h : Reachable cap rate s) (ht : s.elapsed ≤ duration)
    (hbudget : cap * duration * rate ≤ budget * den) (hd : 0 < den)
    (hpaid : paid * den = s.settled) : paid ≤ budget := by
  have ha := payout_envelope h
  have hb := Nat.mul_le_mul_right rate (Nat.mul_le_mul_left cap ht)
  have hc : paid * den ≤ budget * den := by omega
  by_cases hle : paid ≤ budget
  · exact hle
  · have hl : budget < paid := by omega
    have hm := Nat.mul_lt_mul_of_pos_right hl hd
    omega

theorem reserve_not_exhausted_before_end
    {cap rate duration budget den paid : Nat} {s : Meter}
    (h : Reachable cap rate s) (ht : s.elapsed < duration)
    (hc : 0 < cap) (hr : 0 < rate) (hd : 0 < den)
    (hbudget : cap * duration * rate ≤ budget * den)
    (hpaid : paid * den = s.settled) : paid < budget := by
  have ha := payout_envelope h
  have hb := Nat.mul_lt_mul_of_pos_right (Nat.mul_lt_mul_of_pos_left ht hc) hr
  have hh : paid * den < budget * den := by omega
  by_cases hlt : paid < budget
  · exact hlt
  · have hl : budget ≤ paid := by omega
    have hm := Nat.mul_le_mul_right den hl
    omega

end ThusFarmBudget
