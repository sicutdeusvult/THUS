/-
THUS · the Guard: while a coin is on its curve, no wallet holds more than the cap, and the coin does not move between
wallets.

The guard is a Token-2022 transfer hook: Token-2022 calls it inside every transfer of the coin, after it has credited the
destination, and the transfer fails unless the hook says yes. `verdict` is what the hook says, from the four things it reads
of a transfer:

  the source token account is owned by the curve      a buy:  it must land in the receiving wallet's ASSOCIATED token account,
                                                              and that account must not hold more than the cap once credited
  the destination is owned by the curve               a sell: always allowed
  neither                                             wallet to wallet: refused

Then the ledger: one wallet's holdings, and everything that can be tried on them. What is NOT modelled, and is the token
program's and the runtime's to keep: that the hook is called on every transfer, that an associated token account's owner cannot
be changed (Token-2022 creates them with an immutable owner), and that only the curve's program moves coins out of the curve.
-/
import Thus.Basic

namespace Thus.Guard

/-- The cap in raw units is the stated share of the supply, rounded down. -/
def maxRaw (supply bps : Nat) : Nat := supply * bps / 10000

/-- What the hook answers. The three refusals are the program's errors 0, 1 and 7. -/
inductive Verdict where
  | allow
  | overCap
  | walletToWallet
  | notAssociated
  deriving DecidableEq

/-- The hook's decision. `after` is what the destination holds once credited. -/
def verdict (cap : Nat) (fromCurve toCurve associated : Bool) (after : Nat) : Verdict :=
  match fromCurve, toCurve, associated with
  | true, _, false => Verdict.notAssociated
  | true, _, true => if after ≤ cap then Verdict.allow else Verdict.overCap
  | false, true, _ => Verdict.allow
  | false, false, _ => Verdict.walletToWallet

/-- G1 · The cap is the stated share of the supply, rounded down. -/
theorem cap_is_share_of_supply (supply bps : Nat) :
    maxRaw supply bps * 10000 ≤ supply * bps ∧ supply * bps < (maxRaw supply bps + 1) * 10000 := by
  show supply * bps / 10000 * 10000 ≤ supply * bps ∧ supply * bps < (supply * bps / 10000 + 1) * 10000
  constructor <;> omega

/-- G1 · And never more than the supply. -/
theorem cap_le_supply (supply bps : Nat) (h : bps ≤ 10000) : maxRaw supply bps ≤ supply := by
  have h1 : supply * bps ≤ supply * 10000 := Nat.mul_le_mul (Nat.le_refl supply) h
  show supply * bps / 10000 ≤ supply
  omega

/-- G6 · A buy into the wallet's associated account is allowed exactly when the account stays within the cap: the guard
refuses nothing that fits, to the unit. -/
theorem buy_allowed_iff (cap after : Nat) (toCurve : Bool) :
    verdict cap true toCurve true after = Verdict.allow ↔ after ≤ cap := by
  have e : verdict cap true toCurve true after = if after ≤ cap then Verdict.allow else Verdict.overCap := by
    cases toCurve <;> rfl
  rw [e]
  by_cases h : after ≤ cap
  · rw [ite_eq_left h]
    exact ⟨fun _ => h, fun _ => rfl⟩
  · rw [ite_eq_right h]
    exact ⟨fun hv => (by cases hv), fun hc => absurd hc h⟩

/-- A buy into any other token account is refused, whatever it holds. -/
theorem buy_elsewhere_refused (cap after : Nat) (toCurve : Bool) :
    verdict cap true toCurve false after = Verdict.notAssociated := by
  cases toCurve <;> rfl

/-- G2 · A buy the guard allows lands in the receiving wallet's associated account and leaves it within the cap. -/
theorem allowed_buy_is_within_cap (cap after : Nat) (toCurve associated : Bool)
    (h : verdict cap true toCurve associated after = Verdict.allow) : associated = true ∧ after ≤ cap := by
  cases associated with
  | false =>
    have e : verdict cap true toCurve false after = Verdict.notAssociated := buy_elsewhere_refused cap after toCurve
    rw [e] at h
    cases h
  | true => exact ⟨rfl, (buy_allowed_iff cap after toCurve).mp h⟩

/-- G3 · A sell is always allowed: the guard never keeps a holder in. -/
theorem sell_always_allowed (cap after : Nat) (associated : Bool) :
    verdict cap false true associated after = Verdict.allow := by
  cases associated <;> rfl

/-- G4 · A transfer between two wallets is always refused. -/
theorem wallet_to_wallet_refused (cap after : Nat) (associated : Bool) :
    verdict cap false false associated after = Verdict.walletToWallet := by
  cases associated <;> rfl

/-- One wallet's holdings of the coin: in its associated token account, and in every other token account it owns. -/
structure Holding where
  associated : Nat
  elsewhere : Nat

/-- All of it. -/
def Holding.total (h : Holding) : Nat := h.associated + h.elsewhere

/-- A wallet that holds none of the coin: every wallet, when the coin is created. -/
def nothing : Holding := { associated := 0, elsewhere := 0 }

/-- Everything that can be tried on a wallet's holdings while the coin is on its curve. The first flag says which of the
wallet's accounts: its associated one (`true`) or another. For a sell and a send, the last two are what the hook is shown of
the account on the other side. -/
inductive Attempt where
  | buy (own : Bool) (amount : Nat)
  | sell (own : Bool) (amount : Nat) (seenAssociated : Bool) (seenAfter : Nat)
  | receive (own : Bool) (amount : Nat)
  | send (own : Bool) (amount : Nat) (seenAssociated : Bool) (seenAfter : Nat)

def balance (h : Holding) : Bool → Nat
  | true => h.associated
  | false => h.elsewhere

def credit (h : Holding) (amount : Nat) : Bool → Holding
  | true => { associated := h.associated + amount, elsewhere := h.elsewhere }
  | false => { associated := h.associated, elsewhere := h.elsewhere + amount }

def debit (h : Holding) (amount : Nat) : Bool → Holding
  | true => { associated := h.associated - amount, elsewhere := h.elsewhere }
  | false => { associated := h.associated, elsewhere := h.elsewhere - amount }

/-- What the hook answers when the attempt reaches it. -/
def seen (cap : Nat) (h : Holding) : Attempt → Verdict
  | Attempt.buy own amount => verdict cap true false own (balance h own + amount)
  | Attempt.sell _ _ seenAssociated seenAfter => verdict cap false true seenAssociated seenAfter
  | Attempt.receive own amount => verdict cap false false own (balance h own + amount)
  | Attempt.send _ _ seenAssociated seenAfter => verdict cap false false seenAssociated seenAfter

/-- The holdings if the attempt goes through. -/
def carried (h : Holding) : Attempt → Holding
  | Attempt.buy own amount => credit h amount own
  | Attempt.sell own amount _ _ => debit h amount own
  | Attempt.receive own amount => credit h amount own
  | Attempt.send own amount _ _ => debit h amount own

/-- One attempt: carried out if the hook allows it; if it refuses, the transaction fails and nothing changes. -/
def step (cap : Nat) (h : Holding) (t : Attempt) : Holding :=
  if seen cap h t = Verdict.allow then carried h t else h

/-- Any number of attempts, one after another. -/
def run (cap : Nat) (h : Holding) : List Attempt → Holding
  | [] => h
  | t :: rest => run cap (step cap h t) rest

/-- A wallet in order: nothing outside its associated account, and that account within the cap. -/
structure Safe (cap : Nat) (h : Holding) : Prop where
  nothing_elsewhere : h.elsewhere = 0
  within_cap : h.associated ≤ cap

theorem step_safe (cap : Nat) (h : Holding) (t : Attempt) (hs : Safe cap h) : Safe cap (step cap h t) := by
  by_cases hv : seen cap h t = Verdict.allow
  · have e : step cap h t = carried h t := by
      show (if seen cap h t = Verdict.allow then carried h t else h) = carried h t
      rw [ite_eq_left hv]
    rw [e]
    cases t with
    | buy own amount =>
      cases own with
      | true =>
        have hle : h.associated + amount ≤ cap := (buy_allowed_iff cap (h.associated + amount) false).mp hv
        exact ⟨hs.nothing_elsewhere, hle⟩
      | false =>
        have e2 : seen cap h (Attempt.buy false amount) = Verdict.notAssociated :=
          buy_elsewhere_refused cap (h.elsewhere + amount) false
        rw [e2] at hv
        cases hv
    | sell own amount seenAssociated seenAfter =>
      cases own with
      | true =>
        have h1 : h.associated ≤ cap := hs.within_cap
        refine ⟨hs.nothing_elsewhere, ?_⟩
        show h.associated - amount ≤ cap
        omega
      | false =>
        have h1 : h.elsewhere = 0 := hs.nothing_elsewhere
        refine ⟨?_, hs.within_cap⟩
        show h.elsewhere - amount = 0
        omega
    | receive own amount =>
      have e2 : seen cap h (Attempt.receive own amount) = Verdict.walletToWallet :=
        wallet_to_wallet_refused cap (balance h own + amount) own
      rw [e2] at hv
      cases hv
    | send own amount seenAssociated seenAfter =>
      have e2 : seen cap h (Attempt.send own amount seenAssociated seenAfter) = Verdict.walletToWallet :=
        wallet_to_wallet_refused cap seenAfter seenAssociated
      rw [e2] at hv
      cases hv
  · have e : step cap h t = h := by
      show (if seen cap h t = Verdict.allow then carried h t else h) = h
      rw [ite_eq_right hv]
    rw [e]
    exact hs

theorem run_safe (cap : Nat) (ts : List Attempt) : ∀ h : Holding, Safe cap h → Safe cap (run cap h ts) := by
  induction ts with
  | nil =>
    intro h hs
    exact hs
  | cons t rest ih =>
    intro h hs
    exact ih (step cap h t) (step_safe cap h t hs)

/-- G5 · Whatever is tried, in whatever order and however many times, a wallet in order stays in order. -/
theorem safe_stays_safe (cap : Nat) (h : Holding) (ts : List Attempt) (hs : Safe cap h) : (run cap h ts).total ≤ cap := by
  have hr : Safe cap (run cap h ts) := run_safe cap ts h hs
  have h1 : (run cap h ts).elsewhere = 0 := hr.nothing_elsewhere
  have h2 : (run cap h ts).associated ≤ cap := hr.within_cap
  show (run cap h ts).associated + (run cap h ts).elsewhere ≤ cap
  omega

/-- G5 · So no wallet ever holds more than the cap: every wallet starts with nothing. -/
theorem no_wallet_over_cap (cap : Nat) (ts : List Attempt) : (run cap nothing ts).total ≤ cap :=
  safe_stays_safe cap nothing ts ⟨rfl, Nat.zero_le cap⟩

end Thus.Guard
