/-
THUS · the fee a pool takes on a trade, and how it is divided (Meteora's Dynamic Bonding Curve program, config.rs
get_fee_on_amount).

  total       = ⌈amount × (bps × 100000) / 1e9⌉     a basis point is 1e5 of the pool's 1e9 denominator; rounded UP
  protocolAll = ⌊total × 20 / 100⌋
  referral    = ⌊protocolAll × 20 / 100⌋            when a referral account is named, else 0
  trading = total − protocolAll · protocol = protocolAll − referral · net = amount − total

`amount * bps * 100000` below is the same number as the program's `amount * (bps * 100000)`.
-/
import Thus.Basic

namespace Thus.Fee

/-- The whole fee, in the unit of the amount. -/
def total (amount bps : Nat) : Nat := (amount * bps * 100000 + 999999999) / 1000000000

/-- The protocol's side of it: 20%, rounded down. -/
def protocolAll (amount bps : Nat) : Nat := total amount bps * 20 / 100

/-- A referral's part: 20% of the protocol's side when a referral account is named, nothing when none is. -/
def referral (amount bps : Nat) : Bool → Nat
  | true => protocolAll amount bps * 20 / 100
  | false => 0

/-- The partner's side: what THUS claims, and divides between the coin's creator side and the platform. -/
def trading (amount bps : Nat) : Nat := total amount bps - protocolAll amount bps

/-- What the protocol keeps once a referral is paid. -/
def protocol (amount bps : Nat) (named : Bool) : Nat := protocolAll amount bps - referral amount bps named

/-- What the trader is left with. -/
def net (amount bps : Nat) : Nat := amount - total amount bps

/-- F1 · The fee is `amount × bps / 10000`, rounded up. -/
theorem total_is_ceiling (amount bps : Nat) : total amount bps = (amount * bps + 9999) / 10000 := by
  unfold total
  omega

/-- F4 · The rounding is against the trader and under one unit: `amount·bps ≤ total·10000 < amount·bps + 10000`. -/
theorem total_rounds_up_under_one (amount bps : Nat) :
    amount * bps ≤ total amount bps * 10000 ∧ total amount bps * 10000 < amount * bps + 10000 := by
  have h := total_is_ceiling amount bps
  constructor <;> omega

/-- F3 · A fee of at most 100% is never more than the amount. -/
theorem total_le_amount (amount bps : Nat) (h : bps ≤ 10000) : total amount bps ≤ amount := by
  have h0 := total_is_ceiling amount bps
  have h1 : amount * bps ≤ amount * 10000 := Nat.mul_le_mul (Nat.le_refl amount) h
  omega

/-- F2 · What the trader keeps plus the fee is the amount. -/
theorem net_add_total (amount bps : Nat) (h : bps ≤ 10000) : net amount bps + total amount bps = amount := by
  have h1 := total_le_amount amount bps h
  show amount - total amount bps + total amount bps = amount
  omega

/-- F2 · The three parts of a fee are the whole fee. -/
theorem parts_sum (amount bps : Nat) (named : Bool) :
    trading amount bps + protocol amount bps named + referral amount bps named = total amount bps := by
  cases named with
  | false =>
    show total amount bps - total amount bps * 20 / 100 + (total amount bps * 20 / 100 - 0) + 0 = total amount bps
    omega
  | true =>
    show total amount bps - total amount bps * 20 / 100
        + (total amount bps * 20 / 100 - total amount bps * 20 / 100 * 20 / 100)
        + total amount bps * 20 / 100 * 20 / 100 = total amount bps
    omega

/-- F5 · The protocol's side, referral included, is 20% of the fee, rounded down. -/
theorem protocol_side (amount bps : Nat) (named : Bool) :
    protocol amount bps named + referral amount bps named = total amount bps * 20 / 100 := by
  cases named with
  | false =>
    show total amount bps * 20 / 100 - 0 + 0 = total amount bps * 20 / 100
    omega
  | true =>
    show total amount bps * 20 / 100 - total amount bps * 20 / 100 * 20 / 100 + total amount bps * 20 / 100 * 20 / 100
        = total amount bps * 20 / 100
    omega

/-- F5 · The partner's side is never under 80% of the fee. -/
theorem trading_at_least_four_fifths (amount bps : Nat) : total amount bps * 4 ≤ trading amount bps * 5 := by
  show total amount bps * 4 ≤ (total amount bps - total amount bps * 20 / 100) * 5
  omega

/-- F5 · A referral never gets more than 4% of the fee. -/
theorem referral_at_most_four_percent (amount bps : Nat) (named : Bool) :
    referral amount bps named * 25 ≤ total amount bps := by
  cases named with
  | false =>
    show 0 * 25 ≤ total amount bps
    omega
  | true =>
    show total amount bps * 20 / 100 * 20 / 100 * 25 ≤ total amount bps
    omega

/-- F6 · A bigger trade never pays a smaller fee. -/
theorem total_mono_amount (a b bps : Nat) (h : a ≤ b) : total a bps ≤ total b bps := by
  have ha := total_is_ceiling a bps
  have hb := total_is_ceiling b bps
  have h1 : a * bps ≤ b * bps := Nat.mul_le_mul h (Nat.le_refl bps)
  omega

/-- F6 · Nor does a higher rate. -/
theorem total_mono_bps (amount p q : Nat) (h : p ≤ q) : total amount p ≤ total amount q := by
  have hp := total_is_ceiling amount p
  have hq := total_is_ceiling amount q
  have h1 : amount * p ≤ amount * q := Nat.mul_le_mul (Nat.le_refl amount) h
  omega

/-- The fee from a fee numerator, the form a schedule holds a fee in (a basis point is 100000 of it). -/
def ofNumerator (amount numerator : Nat) : Nat := (amount * numerator + 999999999) / 1000000000

/-- A fee in basis points is the fee of its numerator. -/
theorem total_eq_ofNumerator (amount bps : Nat) : total amount bps = ofNumerator amount (bps * 100000) := by
  show (amount * bps * 100000 + 999999999) / 1000000000 = (amount * (bps * 100000) + 999999999) / 1000000000
  rw [Nat.mul_assoc]

/-- F3 · Whatever a schedule holds, up to 100%, the fee is never more than the amount. -/
theorem ofNumerator_le_amount (amount numerator : Nat) (h : numerator ≤ 1000000000) :
    ofNumerator amount numerator ≤ amount := by
  have h1 : amount * numerator ≤ amount * 1000000000 := Nat.mul_le_mul (Nat.le_refl amount) h
  show (amount * numerator + 999999999) / 1000000000 ≤ amount
  omega

/-- The same division, from a fee already worked out: the protocol's side. -/
def protocolOf (fee : Nat) : Nat := fee * 20 / 100

/-- The most a referral can be paid of it. -/
def referralOf (fee : Nat) : Nat := protocolOf fee * 20 / 100

/-- The partner's side of it: the claim. -/
def tradingOf (fee : Nat) : Nat := fee - protocolOf fee

theorem protocolAll_eq (amount bps : Nat) : protocolAll amount bps = protocolOf (total amount bps) := rfl

theorem trading_eq (amount bps : Nat) : trading amount bps = tradingOf (total amount bps) := rfl

theorem referral_eq (amount bps : Nat) : referral amount bps true = referralOf (total amount bps) := rfl

end Thus.Fee
