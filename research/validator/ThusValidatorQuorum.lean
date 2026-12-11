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


/-! Typed synthetic vote-set projection, not a wire parser or authentication.
Each committee index is visited once. The executable admission layer
separately rejects invalid indices, duplicates and nonpositive weights. -/

structure VoteContext where
  epoch : Nat
  roundId : Nat
  weights : List Nat
  deriving DecidableEq

structure BoundVoteSet where
  context : VoteContext
  candidate : String
  voters : List Nat

def projectRows (left right faulty : List Nat) : List Nat → Nat → List Member
  | [], _ => []
  | w :: ws, i =>
    ⟨w, left.contains i, right.contains i, faulty.contains i⟩ ::
      projectRows left right faulty ws (i + 1)

def boundRows (l r : BoundVoteSet) (faulty : List Nat) : Option (List Member) :=
  if l.context = r.context then
    if l.candidate = r.candidate then none
    else some (projectRows l.voters r.voters faulty l.context.weights 0)
  else none

theorem projectRows_total (l r f ws : List Nat) (i : Nat) :
    totalWeight (projectRows l r f ws i) = ws.sum := by
  induction ws generalizing i with
  | nil => rfl
  | cons w ws ih => simp [projectRows, totalWeight, ih]

theorem boundRows_reject_context (l r : BoundVoteSet) (f : List Nat)
    (h : l.context ≠ r.context) : boundRows l r f = none := by
  simp [boundRows, h]

theorem boundRows_reject_candidate (l r : BoundVoteSet) (f : List Nat)
    (h : l.candidate = r.candidate) : boundRows l r f = none := by
  by_cases hc : l.context = r.context <;> simp [boundRows, hc, h]

theorem boundRows_same_context (l r : BoundVoteSet) (f : List Nat)
    (hc : l.context = r.context) (hd : l.candidate ≠ r.candidate) :
    boundRows l r f =
      some (projectRows l.voters r.voters f l.context.weights 0) := by
  simp [boundRows, hc, hd]

theorem boundRows_sound (l r : BoundVoteSet) (f : List Nat) (rows : List Member)
    (h : boundRows l r f = some rows) :
    l.context = r.context ∧ l.candidate ≠ r.candidate ∧
      rows = projectRows l.voters r.voters f l.context.weights 0 := by
  by_cases hc : l.context = r.context
  · by_cases hd : l.candidate = r.candidate
    · simp [boundRows, hc, hd] at h
    · have he : projectRows l.voters r.voters f l.context.weights 0 = rows := by
        simpa [boundRows, hc, hd] using h
      exact ⟨hc, hd, he.symm⟩
  · simp [boundRows, hc] at h

theorem boundRows_total (l r : BoundVoteSet) (f : List Nat) (rows : List Member)
    (h : boundRows l r f = some rows) :
    totalWeight rows = l.context.weights.sum := by
  rw [(boundRows_sound l r f rows h).2.2]
  exact projectRows_total l.voters r.voters f l.context.weights 0

/-- Closed example: repeated indices do not inflate support. -/
theorem projectRows_duplicate_example :
    leftWeight (projectRows [0, 0, 1, 1] [0, 2] [0] [2, 1, 1] 0) = 3 ∧
    rightWeight (projectRows [0, 0, 1, 1] [0, 2] [0] [2, 1, 1] 0) = 3 ∧
    overlapWeight (projectRows [0, 0, 1, 1] [0, 2] [0] [2, 1, 1] 0) = 2 := by
  decide

end ThusValidatorQuorum
