/-
THUS · a fee schedule: a starting fee (`cliff`), a number of periods, and a reduction per period. Block 0 is one (88% for
one period of one block, then the tax) and so is a Shield (88% falling to the tax, a step a minute).

  linear       fee(p) = cliff − reduction × p
  exponential  fee(p) = cliff × (1 − reduction/10000)^p, worked out the way Meteora's program works it out: in fixed-point
               numbers with 64 fractional bits, the power by squaring, every product cut back to 64 bits
  periods past the last count as the last.

The fee is held as a numerator of 1e9: a basis point is 100000 of it. The exponential rule is the program's own arithmetic,
rounding and all, so that a fee worked out here is the fee the pool charges, to the unit: the tests hold it to Meteora's SDK
on every minute of every Shield, and to Meteora's program on a local chain. What a pool charges is Meteora's program; what
is proven here is this rule, and the numbers THUS writes into it.
-/
import Thus.Basic

namespace Thus.Schedule

def linearAt (cliff reduction p : Nat) : Nat := cliff - reduction * p

/-- One, in the program's fixed-point numbers: 2 to the 64. -/
def one64 : Nat := 18446744073709551616

/-- The product of two fixed-point numbers, cut back to 64 fractional bits. -/
def mulQ64 (a b : Nat) : Nat := a * b / one64

/-- The program's power loop, by squaring: `result × squared ^ remaining`. `fuel` is how many bits of the exponent are read. -/
def powLoop : Nat → Nat → Nat → Nat → Nat
  | 0, _, result, _ => result
  | fuel + 1, squared, result, remaining =>
    if remaining = 0 then result
    else powLoop fuel (mulQ64 squared squared) (if remaining % 2 = 1 then mulQ64 result squared else result) (remaining / 2)

/-- `base` to the power `exp`, for a base of at most one. -/
def powQ64 (base exp : Nat) : Nat := powLoop 64 base one64 exp

/-- The fee numerator of an exponential schedule in period `p`, for a reduction above zero. -/
def expAt (cliff reduction p : Nat) : Nat :=
  if p = 0 then cliff else cliff * powQ64 (one64 - reduction * one64 / 10000) p / one64

/-- The fee numerator in period `p`. -/
def feeAt (linear : Bool) (cliff periods reduction p : Nat) : Nat :=
  match linear with
  | true => linearAt cliff reduction (min p periods)
  | false => expAt cliff reduction (min p periods)

theorem mulQ64_le (a b : Nat) (ha : a ≤ one64) (hb : b ≤ one64) : mulQ64 a b ≤ one64 := by
  have h : a * b ≤ one64 * one64 := Nat.mul_le_mul ha hb
  exact Nat.div_le_of_le_mul h

theorem powLoop_le (fuel : Nat) :
    ∀ squared result remaining, squared ≤ one64 → result ≤ one64 → powLoop fuel squared result remaining ≤ one64 := by
  induction fuel with
  | zero =>
    intro squared result remaining _ hr
    exact hr
  | succ fuel ih =>
    intro squared result remaining hs hr
    show (if remaining = 0 then result
      else powLoop fuel (mulQ64 squared squared) (if remaining % 2 = 1 then mulQ64 result squared else result) (remaining / 2)) ≤ one64
    by_cases h0 : remaining = 0
    · rw [ite_eq_left h0]
      exact hr
    · rw [ite_eq_right h0]
      apply ih
      · exact mulQ64_le squared squared hs hs
      · by_cases h1 : remaining % 2 = 1
        · rw [ite_eq_left h1]
          exact mulQ64_le result squared hr hs
        · rw [ite_eq_right h1]
          exact hr

/-- A power of a number that is at most one is at most one. -/
theorem powQ64_le (base exp : Nat) (h : base ≤ one64) : powQ64 base exp ≤ one64 :=
  powLoop_le 64 base one64 exp h (Nat.le_refl one64)

/-- An exponential schedule is never above where it starts. -/
theorem expAt_le_cliff (cliff reduction p : Nat) : expAt cliff reduction p ≤ cliff := by
  show (if p = 0 then cliff else cliff * powQ64 (one64 - reduction * one64 / 10000) p / one64) ≤ cliff
  by_cases h0 : p = 0
  · rw [ite_eq_left h0]
    exact Nat.le_refl cliff
  · rw [ite_eq_right h0]
    have hb : one64 - reduction * one64 / 10000 ≤ one64 := Nat.sub_le _ _
    have hp : powQ64 (one64 - reduction * one64 / 10000) p ≤ one64 := powQ64_le _ p hb
    have h : cliff * powQ64 (one64 - reduction * one64 / 10000) p ≤ one64 * cliff := by
      rw [Nat.mul_comm one64 cliff]
      exact Nat.mul_le_mul (Nat.le_refl cliff) hp
    exact Nat.div_le_of_le_mul h

/-- What never rises from one period to the next, up to period `n`, is no higher later than earlier. -/
theorem falls_of_steps (f : Nat → Nat) (n : Nat) (h : ∀ p, p < n → f (p + 1) ≤ f p) :
    ∀ k p, p + k ≤ n → f (p + k) ≤ f p := by
  intro k
  induction k with
  | zero =>
    intro p _
    exact Nat.le_refl _
  | succ k ih =>
    intro p hp
    have h1 : f (p + k + 1) ≤ f (p + k) := h (p + k) (by omega)
    have h2 : f (p + k) ≤ f p := ih p (by omega)
    have e : p + (k + 1) = p + k + 1 := by omega
    rw [e]
    exact Nat.le_trans h1 h2

theorem linearAt_antitone (cliff reduction p q : Nat) (h : p ≤ q) : linearAt cliff reduction q ≤ linearAt cliff reduction p := by
  have h1 : reduction * p ≤ reduction * q := Nat.mul_le_mul (Nat.le_refl reduction) h
  show cliff - reduction * q ≤ cliff - reduction * p
  omega

/-- S1 · A linear schedule only falls: a later period never pays more than an earlier one. -/
theorem only_falls_linear (cliff periods reduction p q : Nat) (h : p ≤ q) :
    feeAt true cliff periods reduction q ≤ feeAt true cliff periods reduction p := by
  have hm : min p periods ≤ min q periods := by omega
  exact linearAt_antitone cliff reduction (min p periods) (min q periods) hm

/-- S1 · An exponential schedule that never rises from one period to the next never rises at all. -/
theorem only_falls_exponential (cliff periods reduction : Nat)
    (steps : ∀ p, p < periods → expAt cliff reduction (p + 1) ≤ expAt cliff reduction p) (p q : Nat) (h : p ≤ q) :
    feeAt false cliff periods reduction q ≤ feeAt false cliff periods reduction p := by
  show expAt cliff reduction (min q periods) ≤ expAt cliff reduction (min p periods)
  have e : min q periods = min p periods + (min q periods - min p periods) := by omega
  rw [e]
  exact falls_of_steps (expAt cliff reduction) periods steps (min q periods - min p periods) (min p periods) (by omega)

/-- S2 · It starts at its peak. -/
theorem starts_at_peak (linear : Bool) (cliff periods reduction : Nat) : feeAt linear cliff periods reduction 0 = cliff := by
  have h0 : min 0 periods = 0 := by omega
  cases linear with
  | false =>
    show expAt cliff reduction (min 0 periods) = cliff
    rw [h0]
    rfl
  | true =>
    have e : linearAt cliff reduction (min 0 periods) = linearAt cliff reduction 0 := by rw [h0]
    have e0 : linearAt cliff reduction 0 = cliff := by
      show cliff - reduction * 0 = cliff
      omega
    show linearAt cliff reduction (min 0 periods) = cliff
    omega

/-- S3 · It is never above its peak. -/
theorem never_above_peak (linear : Bool) (cliff periods reduction p : Nat) : feeAt linear cliff periods reduction p ≤ cliff := by
  cases linear with
  | false => exact expAt_le_cliff cliff reduction (min p periods)
  | true =>
    have h := only_falls_linear cliff periods reduction 0 p (Nat.zero_le p)
    have h0 := starts_at_peak true cliff periods reduction
    omega

/-- S4 · After its last period it stays where it ended. -/
theorem stays_after_last_period (linear : Bool) (cliff periods reduction p : Nat) (h : periods ≤ p) :
    feeAt linear cliff periods reduction p = feeAt linear cliff periods reduction periods := by
  have h1 : min p periods = min periods periods := by omega
  cases linear with
  | false =>
    show expAt cliff reduction (min p periods) = expAt cliff reduction (min periods periods)
    rw [h1]
  | true =>
    show linearAt cliff reduction (min p periods) = linearAt cliff reduction (min periods periods)
    rw [h1]

/-- B4 · Block 0's schedule as THUS writes it (88% for one period, then the tax) is 88% in period 0. -/
theorem block0_first_period (tax : Nat) : feeAt true (8800 * 100000) 1 ((8800 - tax) * 100000) 0 = 8800 * 100000 :=
  starts_at_peak true (8800 * 100000) 1 ((8800 - tax) * 100000)

/-- B4 · And the tax in every period after it. -/
theorem block0_later_periods (tax p : Nat) (ht : tax ≤ 8800) (hp : 1 ≤ p) :
    feeAt true (8800 * 100000) 1 ((8800 - tax) * 100000) p = tax * 100000 := by
  have h1 : min p 1 = 1 := by omega
  have e : linearAt (8800 * 100000) ((8800 - tax) * 100000) (min p 1) = linearAt (8800 * 100000) ((8800 - tax) * 100000) 1 := by
    rw [h1]
  have e1 : linearAt (8800 * 100000) ((8800 - tax) * 100000) 1 = tax * 100000 := by
    show 8800 * 100000 - (8800 - tax) * 100000 * 1 = tax * 100000
    omega
  show linearAt (8800 * 100000) ((8800 - tax) * 100000) (min p 1) = tax * 100000
  omega

end Thus.Schedule
