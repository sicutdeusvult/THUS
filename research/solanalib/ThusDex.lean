import ThusMachine

/-! Hypothetical constant-product AMM, not the live Meteora pool model.
Natural-number arithmetic. Exact-input swaps retain the input fee in reserves.
No external calls, account ownership, LP issuance, routing, or bytecode semantics.
The executable API separately enforces u64 balances, positive output and min-out. -/
namespace ThusDex
open Solanalib.Runtime

def swapFee (gross bps : Nat) : Nat := (gross * bps + 9999) / 10000
def effective (gross bps : Nat) : Nat := gross - swapFee gross bps
def amountOut (x y gross bps : Nat) : Nat :=
  y * effective gross bps / (x + effective gross bps)

theorem fee_bounded (gross bps : Nat) (h : bps ≤ 10000) :
    swapFee gross bps ≤ gross := by
  have hm := Nat.mul_le_mul (Nat.le_refl gross) h
  unfold swapFee
  omega

theorem fee_rounds_up (gross bps : Nat) :
    gross * bps ≤ swapFee gross bps * 10000 ∧
    swapFee gross bps * 10000 < gross * bps + 10000 := by
  unfold swapFee
  constructor <;> omega

theorem fee_partition (gross bps : Nat) (h : bps ≤ 10000) :
    effective gross bps + swapFee gross bps = gross :=
  Nat.sub_add_cancel (fee_bounded gross bps h)

theorem output_lt_reserve (x y gross bps : Nat) (hx : 0 < x) (hy : 0 < y) :
    amountOut x y gross bps < y := by
  have hd : 0 < x + effective gross bps := by omega
  unfold amountOut
  apply (Nat.div_lt_iff_lt_mul hd).2
  rw [Nat.mul_add]
  have hp : 0 < y * x := Nat.mul_pos hy hx
  omega

theorem output_rounds_down (x y gross bps : Nat) (hx : 0 < x) :
    amountOut x y gross bps * (x + effective gross bps) ≤ y * effective gross bps ∧
    y * effective gross bps < (amountOut x y gross bps + 1) * (x + effective gross bps) := by
  have hd : 0 < x + effective gross bps := by omega
  constructor
  · exact Nat.div_mul_le_self _ _
  · have h : y * effective gross bps / (x + effective gross bps) <
        amountOut x y gross bps + 1 := by
      change amountOut x y gross bps < amountOut x y gross bps + 1
      omega
    exact (Nat.div_lt_iff_lt_mul hd).1 h

theorem reserve_product_nondecreasing (x y gross bps : Nat) (hx : 0 < x) (hy : 0 < y) :
    x * y ≤ (x + gross) * (y - amountOut x y gross bps) := by
  let n := effective gross bps
  let o := amountOut x y gross bps
  have hle : o ≤ y := Nat.le_of_lt (output_lt_reserve x y gross bps hx hy)
  have hdiv : o * (x + n) ≤ y * n := Nat.div_mul_le_self _ _
  have hsum : (x + n) * (y - o) + (x + n) * o = x * y + n * y := by
    calc
      _ = (x + n) * ((y - o) + o) := (Nat.mul_add _ _ _).symm
      _ = (x + n) * y := by rw [Nat.sub_add_cancel hle]
      _ = x * y + n * y := Nat.add_mul _ _ _
  rw [Nat.mul_comm o (x + n), Nat.mul_comm y n] at hdiv
  have hp : x * y ≤ (x + n) * (y - o) := by omega
  have hn : n ≤ gross := Nat.sub_le _ _
  have hinc : x + n ≤ x + gross := by omega
  exact Nat.le_trans hp (Nat.mul_le_mul_right (y - o) hinc)

/-- Same pool, reverse the full first output immediately, no intervening trades
or external value flows. This is not a claim about arbitrage or market prices. -/
theorem roundtrip_no_free_profit (x y gross bps : Nat) (hx : 0 < x) (hy : 0 < y) :
    amountOut (y - amountOut x y gross bps) (x + gross)
      (amountOut x y gross bps) bps ≤ gross := by
  let o := amountOut x y gross bps
  let r := amountOut (y - o) (x + gross) o bps
  have ho : o < y := output_lt_reserve x y gross bps hx hy
  have hy' : 0 < y - o := by omega
  have hx' : 0 < x + gross := by omega
  have h1 : x * y ≤ (x + gross) * (y - o) :=
    reserve_product_nondecreasing x y gross bps hx hy
  have h2 : (y - o) * (x + gross) ≤ ((y - o) + o) * ((x + gross) - r) :=
    reserve_product_nondecreasing (y - o) (x + gross) o bps hy' hx'
  rw [Nat.sub_add_cancel (Nat.le_of_lt ho), Nat.mul_comm (y - o) (x + gross)] at h2
  have h := Nat.le_trans h1 h2
  rw [Nat.mul_comm x y] at h
  have hbound := Nat.le_of_mul_le_mul_left h hy
  change r ≤ gross
  omega

/-- Proportional redemption arithmetic only, assuming legitimate outstanding
shares. This does not establish LP issuance, ownership or token transfer liveness. -/
def redeemAmount (reserve shares total : Nat) : Nat := reserve * shares / total

theorem redemption_bounded (reserve shares total : Nat) (h : shares ≤ total) :
    redeemAmount reserve shares total ≤ reserve := by
  unfold redeemAmount
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm total reserve]
  exact Nat.mul_le_mul_left reserve h

theorem full_redemption (reserve total : Nat) (h : 0 < total) :
    redeemAmount reserve total total = reserve :=
  Nat.mul_div_cancel reserve h

structure SwapNumbers where
  fee : Nat
  net : Nat
  output : Nat
  reserveX : Nat
  reserveY : Nat
  deriving Repr

def swapNumbers (x y gross bps : Nat) : SwapNumbers :=
  ⟨swapFee gross bps, effective gross bps, amountOut x y gross bps,
   x + gross, y - amountOut x y gross bps⟩

abbrev SwapReady (x y gross bps minOut : Nat) : Prop :=
  0 < x ∧ 0 < y ∧ 0 < gross ∧ x + gross < U64_LIMIT ∧ y < U64_LIMIT ∧
    bps ≤ 10000 ∧ 0 < amountOut x y gross bps ∧ minOut ≤ amountOut x y gross bps

def swapQuote (x y gross bps minOut : Nat) : Option SwapNumbers :=
  if SwapReady x y gross bps minOut then some (swapNumbers x y gross bps) else none

/-- Every input satisfying the explicit admissibility conditions returns the
computed quote. This does not prove chain-level progress. -/
theorem swap_quote_progress (x y gross bps minOut : Nat)
    (ready : SwapReady x y gross bps minOut) :
    swapQuote x y gross bps minOut = some (swapNumbers x y gross bps) := by
  simp [swapQuote, ready]

theorem accepted_quote_safe {x y gross bps minOut : Nat} {q : SwapNumbers}
    (accepted : swapQuote x y gross bps minOut = some q) :
    minOut ≤ q.output ∧ 0 < q.output ∧ q.output < y ∧ 0 < q.reserveY ∧
    q.reserveX < U64_LIMIT ∧ q.reserveY < U64_LIMIT ∧
    x * y ≤ q.reserveX * q.reserveY ∧ q.net + q.fee = gross := by
  by_cases ready : SwapReady x y gross bps minOut
  · have eq : swapNumbers x y gross bps = q := by
      exact Option.some.inj (by simpa only [swapQuote, if_pos ready] using accepted)
    subst q
    rcases ready with ⟨hx, hy, _hg, hX, hY, hbps, hOut, hMin⟩
    have hlt := output_lt_reserve x y gross bps hx hy
    have hpos : 0 < y - amountOut x y gross bps := by omega
    have hY' : y - amountOut x y gross bps < U64_LIMIT :=
      Nat.lt_of_le_of_lt (Nat.sub_le _ _) hY
    exact ⟨hMin, hOut, hlt, hpos, hX, hY',
      reserve_product_nondecreasing x y gross bps hx hy, fee_partition gross bps hbps⟩
  · simp [swapQuote, ready] at accepted

abbrev RedeemReady (x y shares total : Nat) : Prop :=
  x < U64_LIMIT ∧ y < U64_LIMIT ∧ 0 < shares ∧ shares ≤ total ∧ total < U64_LIMIT

def redeemQuote (x y shares total : Nat) : Option (Nat × Nat) :=
  if RedeemReady x y shares total then
    some (redeemAmount x shares total, redeemAmount y shares total)
  else none

example : (swapNumbers 1000 2000 100 30).output = 180 := by decide
example : (swapNumbers 1000 2000 100 30).fee = 1 := by decide
example : amountOut 1820 1100 180 30 ≤ 100 := by decide
example : redeemAmount 1001 3 10 = 300 := by decide
end ThusDex
