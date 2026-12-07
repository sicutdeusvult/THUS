/-
THUS · Block 0: a swap in the block that creates a coin pays 88%, every later swap the coin's tax.

A launch is one transaction and it lands in one block. A buy that lands in that same block is the earliest and cheapest buy
there can be, and it is nearly always a bundle: the creation and the buys handed to the block builder together, so nobody can
get in between. Block 0 is the rule against it. Whoever swaps in the creation block pays 88% of what they put in, to the pool,
as a fee; one block later the coin's own tax applies.

`bps` is the one number. A THUS coin's tax is always under it, which is the one thing `creation_block_pays_most` asks.
-/
import Thus.Fee

namespace Thus.Block0

/-- What a swap in the creation block pays, in basis points: 88%. -/
def bps : Nat := 8800

/-- The fee of a swap landing in `slot`, for a coin created in `created`, in basis points. A swap cannot land before the pool
exists, so `slot` is `created` or later. -/
def feeAt (tax slot created : Nat) : Nat := if slot = created then bps else tax

/-- B1 · The creation block pays 88%. -/
theorem creation_block_pays_88 (tax created : Nat) : feeAt tax created created = 8800 := by
  show (if created = created then 8800 else tax) = 8800
  rw [ite_eq_left rfl]

/-- B2 · One block later, and ever after, a swap pays the tax. -/
theorem later_blocks_pay_the_tax (tax slot created : Nat) (h : created < slot) : feeAt tax slot created = tax := by
  have h1 : ¬ (slot = created) := by omega
  show (if slot = created then 8800 else tax) = tax
  rw [ite_eq_right h1]

/-- B3 · No later block pays as much as the creation block. -/
theorem creation_block_pays_most (tax slot created : Nat) (hv : tax < 8800) (h : created < slot) :
    feeAt tax slot created < feeAt tax created created := by
  have h1 := later_blocks_pay_the_tax tax slot created h
  have h2 := creation_block_pays_88 tax created
  omega

/-- B5 · A buyer in the creation block keeps at most 12% of what they put in (12% is 3/25). -/
theorem buyer_keeps_at_most_12 (amount : Nat) : Fee.net amount 8800 * 25 ≤ amount * 3 := by
  have h := (Fee.total_rounds_up_under_one amount 8800).1
  have h0 : amount * 22 ≤ Fee.total amount 8800 * 25 := by omega
  clear h
  show (amount - Fee.total amount 8800) * 25 ≤ amount * 3
  omega

/-- B5 · And pays at least 84.48% even when the referral part of the fee is paid back to an account of their own
(84.48% is 528/625). -/
theorem buyer_pays_at_least_8448 (amount : Nat) :
    amount * 528 ≤ (Fee.total amount 8800 - Fee.referral amount 8800 true) * 625 := by
  have h := (Fee.total_rounds_up_under_one amount 8800).1
  have h0 : amount * 22 ≤ Fee.total amount 8800 * 25 := by omega
  have h1 : Fee.referral amount 8800 true * 25 ≤ Fee.total amount 8800 := Fee.referral_at_most_four_percent amount 8800 true
  clear h
  omega

end Thus.Block0
