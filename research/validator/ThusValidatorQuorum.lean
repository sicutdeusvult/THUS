import Lean

/-! Abstract fixed-committee, single-round weighted voting.
Each list row is one distinct member, not an authenticated public key.
There is no network, signature, fork choice, lockout, or liveness model. -/
set_option autoImplicit false
namespace ThusValidatorQuorum

structure Member where
  weight : Nat
  left : Bool
  right : Bool
  faulty : Bool

def totalWeight : List Member → Nat
  | [] => 0
  | m :: ms => m.weight + totalWeight ms

def leftWeight : List Member → Nat
  | [] => 0
  | m :: ms => (if m.left then m.weight else 0) + leftWeight ms

def rightWeight : List Member → Nat
  | [] => 0
  | m :: ms => (if m.right then m.weight else 0) + rightWeight ms

def overlapWeight : List Member → Nat
  | [] => 0
  | m :: ms => (if m.left && m.right then m.weight else 0) + overlapWeight ms

def faultyWeight : List Member → Nat
  | [] => 0
  | m :: ms => (if m.faulty then m.weight else 0) + faultyWeight ms

def NoHonestOverlap : List Member → Prop
  | [] => True
  | m :: ms => (m.left = true → m.right = true → m.faulty = true) ∧ NoHonestOverlap ms

theorem weight_overlap_bound (xs : List Member) :
    leftWeight xs + rightWeight xs ≤ totalWeight xs + overlapWeight xs := by
  induction xs with
  | nil => simp [leftWeight, rightWeight, totalWeight, overlapWeight]
  | cons m ms ih =>
    cases hl : m.left <;> cases hr : m.right <;>
      simp [leftWeight, rightWeight, totalWeight, overlapWeight, hl, hr] <;> omega

theorem overlap_le_faulty (xs : List Member) (h : NoHonestOverlap xs) :
    overlapWeight xs ≤ faultyWeight xs := by
  induction xs with
  | nil => simp [overlapWeight, faultyWeight]
  | cons m ms ih =>
    change (m.left = true → m.right = true → m.faulty = true) ∧ NoHonestOverlap ms at h
    have ht := ih h.2
    have hh : (if m.left && m.right then m.weight else 0) ≤
        (if m.faulty then m.weight else 0) := by
      have hHead := h.1
      cases hl : m.left <;> cases hr : m.right <;> cases hf : m.faulty <;>
        simp [hl, hr, hf] at hHead ⊢
    simp only [overlapWeight, faultyWeight]
    omega

theorem strict_quorum_overlap (xs : List Member)
    (hl : 2 * totalWeight xs < 3 * leftWeight xs)
    (hr : 2 * totalWeight xs < 3 * rightWeight xs) :
    totalWeight xs < 3 * overlapWeight xs := by
  have hb := weight_overlap_bound xs
  omega

theorem conflicting_quorums_impossible (xs : List Member)
    (honest : NoHonestOverlap xs)
    (faultBudget : 3 * faultyWeight xs ≤ totalWeight xs)
    (hl : 2 * totalWeight xs < 3 * leftWeight xs)
    (hr : 2 * totalWeight xs < 3 * rightWeight xs) : False := by
  have ho := strict_quorum_overlap xs hl hr
  have hf := overlap_le_faulty xs honest
  omega

end ThusValidatorQuorum
