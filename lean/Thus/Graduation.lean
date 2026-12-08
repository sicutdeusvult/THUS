/-
THUS · graduation: what happens to what a curve has raised.

A coin trades on its curve until the curve has raised its threshold. Then it graduates into a pool: what was raised, and the
coins kept for it, become the pool's liquidity. The platform may take a stated part of the raise first (`pct`, in percent).
Meteora's program rounds the pool's part UP, so what the platform takes is never more than what was stated.

Of the pool's part Meteora's program then keeps 20 of every 10,000 for itself, rounded down, and the same share of the coins
that graduate with it. What is left is what the pool locks. That number is Meteora's and not THUS's: the theorems below say
what follows from it, and THUS's tests hold it to the program, graduation by graduation.
-/
import Thus.Basic

namespace Thus.Graduation

/-- What goes into the pool of `raised`, when the platform takes `pct` percent of it: rounded up, as the program rounds it. -/
def poolPart (raised pct : Nat) : Nat := (raised * (100 - pct) + 99) / 100

/-- What the platform takes of the raise: the rest. -/
def raiseFee (raised pct : Nat) : Nat := raised - poolPart raised pct

/-- What Meteora's program keeps of a pool's part when a coin graduates: 20 of every 10,000, rounded down. -/
def meteoraPart (pool : Nat) : Nat := pool * 20 / 10000

/-- What the graduated pool locks of `raised`: its part, less what Meteora's program keeps of it. -/
def locked (raised pct : Nat) : Nat := poolPart raised pct - meteoraPart (poolPart raised pct)

/-- G1 · The pool's part is never more than the raise. -/
theorem pool_part_le_raise (raised pct : Nat) : poolPart raised pct ≤ raised := by
  have h : raised * (100 - pct) ≤ raised * 100 := Nat.mul_le_mul (Nat.le_refl raised) (by omega)
  show (raised * (100 - pct) + 99) / 100 ≤ raised
  generalize raised * (100 - pct) = a at h ⊢
  omega

/-- G2 · The pool's part and the platform's part are the whole raise. -/
theorem parts_are_the_raise (raised pct : Nat) : raiseFee raised pct + poolPart raised pct = raised := by
  have h := pool_part_le_raise raised pct
  show raised - poolPart raised pct + poolPart raised pct = raised
  omega

/-- G3 · The platform's part is never more than the stated percent of the raise. -/
theorem raise_fee_is_capped (raised pct : Nat) (h : pct ≤ 100) : raiseFee raised pct * 100 ≤ raised * pct := by
  have e : raised * (100 - pct) + raised * pct = raised * 100 := by
    rw [← Nat.mul_add, Nat.sub_add_cancel h]
  show (raised - (raised * (100 - pct) + 99) / 100) * 100 ≤ raised * pct
  generalize raised * (100 - pct) = a at e ⊢
  generalize raised * pct = b at e ⊢
  omega

/-- G4 · With nothing stated, the platform takes nothing of the raise. -/
theorem no_fee_takes_nothing (raised : Nat) : raiseFee raised 0 = 0 := by
  show raised - (raised * (100 - 0) + 99) / 100 = 0
  omega

/-- G5 · What Meteora's program keeps is never more than 0.2% of the pool's part. -/
theorem meteora_part_is_capped (pool : Nat) : meteoraPart pool * 500 ≤ pool := by
  show pool * 20 / 10000 * 500 ≤ pool
  omega

/-- G6 · The platform's part, what Meteora's program keeps and what the pool locks are the whole raise. -/
theorem three_parts_are_the_raise (raised pct : Nat) :
    raiseFee raised pct + meteoraPart (poolPart raised pct) + locked raised pct = raised := by
  have h := parts_are_the_raise raised pct
  show raiseFee raised pct + poolPart raised pct * 20 / 10000 + (poolPart raised pct - poolPart raised pct * 20 / 10000) = raised
  generalize poolPart raised pct = p at h ⊢
  omega

/-- G7 · The pool locks at least 99.8% of its part. -/
theorem locked_is_most_of_the_pool_part (raised pct : Nat) : poolPart raised pct * 9980 ≤ locked raised pct * 10000 := by
  show poolPart raised pct * 9980 ≤ (poolPart raised pct - poolPart raised pct * 20 / 10000) * 10000
  generalize poolPart raised pct = p
  omega

end Thus.Graduation
