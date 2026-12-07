/-
THUS · who gets what of a claim.

  A list of weights becomes shares of 10000: each weight of the whole, rounded down, and the last entry takes what the rounding
  left. A claim is divided the same way: the creator's side is its share of the claim, rounded down, the platform's side is the
  rest; each wallet of the list gets its share of the creator's side, rounded down, and the last wallet takes what is left.
-/
import Thus.Basic

namespace Thus.Shares

/-- The shares the `n` weights `w` come to. -/
def normalized (w : Nat → Nat) (n : Nat) : Nat → Nat := lastTakesRest 10000 (sumTo w n) w n

/-- What each of the `n` wallets with shares `b` is paid out of `amount`. -/
def payout (amount : Nat) (b : Nat → Nat) (n : Nat) : Nat → Nat := lastTakesRest amount 10000 b n

/-- The creator's side of a claim: its share, rounded down. -/
def creatorSide (claimed shareBps : Nat) : Nat := claimed * shareBps / 10000

/-- The platform's side: the rest. -/
def platformSide (claimed shareBps : Nat) : Nat := claimed - creatorSide claimed shareBps

/-- D1 · The shares add up to exactly 100%, whatever the weights. -/
theorem shares_sum_to_whole (w : Nat → Nat) (m : Nat) (hW : 0 < sumTo w (m + 1)) :
    sumTo (normalized w (m + 1)) (m + 1) = 10000 :=
  lastTakesRest_sum 10000 (sumTo w (m + 1)) hW w m (sumTo_le_succ w m)

/-- D1 · A share is its weight of the whole, rounded down. -/
theorem share_is_weight_rounded_down (w : Nat → Nat) (n i : Nat) (h : i + 1 < n) :
    normalized w n i = 10000 * w i / sumTo w n :=
  lastTakesRest_front 10000 (sumTo w n) w n i h

/-- D1 · The last share takes what the rounding left: its own weight of the whole, and less than 0.01% a wallet more. -/
theorem last_share_takes_the_rounding (w : Nat → Nat) (m : Nat) (hW : 0 < sumTo w (m + 1)) :
    10000 * w m / sumTo w (m + 1) ≤ normalized w (m + 1) m ∧
    normalized w (m + 1) m < 10000 * w m / sumTo w (m + 1) + (m + 1) :=
  ⟨lastTakesRest_last_ge 10000 (sumTo w (m + 1)) hW w m (Nat.le_refl (sumTo w (m + 1))),
   lastTakesRest_last_lt 10000 (sumTo w (m + 1)) hW w m rfl⟩

/-- D4 · The creator's side is never more than the claim. -/
theorem creator_side_le_claim (claimed shareBps : Nat) (h : shareBps ≤ 10000) : creatorSide claimed shareBps ≤ claimed := by
  have h1 : claimed * shareBps ≤ claimed * 10000 := Nat.mul_le_mul (Nat.le_refl claimed) h
  show claimed * shareBps / 10000 ≤ claimed
  omega

/-- D2 · The creator's side and the platform's side are the whole claim. -/
theorem sides_are_the_claim (claimed shareBps : Nat) (h : shareBps ≤ 10000) :
    creatorSide claimed shareBps + platformSide claimed shareBps = claimed := by
  have h1 := creator_side_le_claim claimed shareBps h
  show creatorSide claimed shareBps + (claimed - creatorSide claimed shareBps) = claimed
  omega

/-- D2 · The wallets are paid exactly the creator's side, to the unit. -/
theorem payouts_are_the_creator_side (amount : Nat) (b : Nat → Nat) (m : Nat) (hb : sumTo b (m + 1) = 10000) :
    sumTo (payout amount b (m + 1)) (m + 1) = amount := by
  have h1 : sumTo b m ≤ sumTo b (m + 1) := sumTo_le_succ b m
  have h2 : sumTo b m ≤ 10000 := by omega
  exact lastTakesRest_sum amount 10000 (by omega) b m h2

/-- D3 · Each wallet but the last gets its share, rounded down. -/
theorem payout_is_share_rounded_down (amount : Nat) (b : Nat → Nat) (n i : Nat) (h : i + 1 < n) :
    payout amount b n i = amount * b i / 10000 :=
  lastTakesRest_front amount 10000 b n i h

/-- D3 · The last wallet gets its share and the units the rounding left: fewer than there are wallets. -/
theorem last_payout_takes_the_rounding (amount : Nat) (b : Nat → Nat) (m : Nat) (hb : sumTo b (m + 1) = 10000) :
    amount * b m / 10000 ≤ payout amount b (m + 1) m ∧ payout amount b (m + 1) m < amount * b m / 10000 + (m + 1) := by
  have h1 : sumTo b (m + 1) ≤ 10000 := by omega
  exact ⟨lastTakesRest_last_ge amount 10000 (by omega) b m h1, lastTakesRest_last_lt amount 10000 (by omega) b m hb⟩

end Thus.Shares
