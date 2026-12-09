import ThusFarm

/-! Multi-position extension of the single-position Farm accounting model.
The reward formula is reused from ThusFarm. The ledger contains immutable
terms, monotonically increasing time, distinct modeled vault balances, and
append-only position IDs with tombstones. Signature flags and owner IDs are
abstract inputs, not cryptographic authentication. No SPL execution or
on-chain custody is modeled. -/
namespace ThusFarmLedger

open Solanalib.Runtime

structure Entry where
  ownerId : Nat
  principal : Nat
  openedSlot : Nat
  deriving Repr

abbrev Book := List (Option Entry)

def claims (weight : Entry → Nat) : Book → Nat
  | [] => 0
  | none :: rest => claims weight rest
  | some p :: rest => weight p + claims weight rest

def lookup : Book → Nat → Option Entry
  | [], _ => none
  | p :: _, 0 => p
  | _ :: rest, n + 1 => lookup rest n

def clearAt : Book → Nat → Book
  | [], _ => []
  | _ :: rest, 0 => none :: rest
  | p :: rest, n + 1 => p :: clearAt rest n

theorem claims_append_one (weight : Entry → Nat) (xs : Book) (p : Entry) :
    claims weight (xs ++ [some p]) = claims weight xs + weight p := by
  induction xs with
  | nil => simp [claims]
  | cons q qs ih =>
    cases q <;> simp [claims, ih, Nat.add_assoc]

theorem claims_clear (weight : Entry → Nat) (xs : Book) (id : Nat) (p : Entry)
    (found : lookup xs id = some p) :
    claims weight xs = weight p + claims weight (clearAt xs id) := by
  induction xs generalizing id with
  | nil => simp [lookup] at found
  | cons q qs ih =>
    cases id with
    | zero =>
      have hq : q = some p := found
      subst q
      rfl
    | succ n =>
      have recEq := ih n (show lookup qs n = some p from found)
      cases q <;> simp only [claims, clearAt] <;> omega

theorem clear_same (xs : Book) (id : Nat) :
    lookup (clearAt xs id) id = none := by
  induction xs generalizing id with
  | nil => rfl
  | cons q qs ih =>
    cases id with
    | zero => rfl
    | succ n => exact ih n

theorem clear_other (xs : Book) (id other : Nat) (distinct : id ≠ other) :
    lookup (clearAt xs id) other = lookup xs other := by
  induction xs generalizing id other with
  | nil => rfl
  | cons q qs ih =>
    cases id with
    | zero =>
      cases other with
      | zero => exact False.elim (distinct rfl)
      | succ n => rfl
    | succ n =>
      cases other with
      | zero => rfl
      | succ m => exact ih n m (fun h => distinct (congrArg Nat.succ h))

theorem clear_length (xs : Book) (id : Nat) :
    (clearAt xs id).length = xs.length := by
  induction xs generalizing id with
  | nil => rfl
  | cons q qs ih => cases id <;> simp [clearAt, ih]

theorem append_new_id (xs : Book) (p : Entry) :
    lookup (xs ++ [some p]) xs.length = some p := by
  induction xs with
  | nil => rfl
  | cons q qs ih => simpa [lookup] using ih

theorem append_preserves_old (xs : Book) (p : Entry) (id : Nat)
    (old : id < xs.length) :
    lookup (xs ++ [some p]) id = lookup xs id := by
  induction xs generalizing id with
  | nil => simp at old
  | cons q qs ih =>
    cases id with
    | zero => rfl
    | succ n =>
      have hn : n < qs.length := by simpa using old
      exact ih n hn

def earned (c : ThusFarm.Config) (p : Entry) (slot : Nat) : Nat :=
  ThusFarm.reward c p.principal p.openedSlot slot

def reserved (c : ThusFarm.Config) (p : Entry) : Nat :=
  earned c p c.endSlot

theorem earned_le_reserved (c : ThusFarm.Config) (p : Entry) (slot : Nat) :
    earned c p slot ≤ reserved c p :=
  ThusFarm.reward_bounded c p.principal p.openedSlot slot

structure Ledger where
  terms : ThusFarm.Config
  slot : Nat
  book : Book
  principalBalance : Nat
  rewardBalance : Nat
  freeRewards : Nat
  fundedRewards : Nat
  paidRewards : Nat
  deriving Repr

/-- Distinct modeled vaults, with exact accounting and no unsolicited donations.
Lifetime funding and payouts are unbounded reporting counters; the two
physical-balance analogues are constrained to u64 by Valid. -/
abbrev Solvent (s : Ledger) : Prop :=
  s.principalBalance = claims Entry.principal s.book ∧
  s.rewardBalance = s.freeRewards + claims (reserved s.terms) s.book ∧
  s.rewardBalance + s.paidRewards = s.fundedRewards

abbrev Valid (s : Ledger) : Prop :=
  Solvent s ∧ s.principalBalance < U64_LIMIT ∧ s.rewardBalance < U64_LIMIT

def initial (c : ThusFarm.Config) (budget : Nat) : Ledger :=
  ⟨c, c.startSlot, [], 0, budget, budget, budget, 0⟩

theorem initial_valid (c : ThusFarm.Config) (budget : Nat) (bound : budget < U64_LIMIT) :
    Valid (initial c budget) := by
  change (0 = 0 ∧ budget = budget + 0 ∧ budget + 0 = budget) ∧
    0 < U64_LIMIT ∧ budget < U64_LIMIT
  exact ⟨⟨rfl, (Nat.add_zero budget).symm, Nat.add_zero budget⟩, by decide, bound⟩

abbrev FundReady (s : Ledger) (amount : Nat) : Prop :=
  Valid s ∧ 0 < amount ∧ s.rewardBalance + amount < U64_LIMIT

def funded (s : Ledger) (amount : Nat) : Ledger :=
  { s with rewardBalance := s.rewardBalance + amount
           freeRewards := s.freeRewards + amount
           fundedRewards := s.fundedRewards + amount }

def fund (s : Ledger) (amount : Nat) : Option Ledger :=
  if FundReady s amount then some (funded s amount) else none

theorem fund_preserves {s post : Ledger} {amount : Nat}
    (accepted : fund s amount = some post) : Valid post ∧ post.terms = s.terms ∧ post.book = s.book := by
  by_cases ready : FundReady s amount
  · have eq : funded s amount = post :=
      Option.some.inj (by simpa only [fund, if_pos ready] using accepted)
    subst post
    rcases ready with ⟨⟨⟨hp, hr, hf⟩, hpb, _hrb⟩, _pos, hcap⟩
    refine ⟨⟨⟨hp, ?_, ?_⟩, hpb, hcap⟩, rfl, rfl⟩
    · change s.rewardBalance + amount = s.freeRewards + amount + claims (reserved s.terms) s.book
      omega
    · change s.rewardBalance + amount + s.paidRewards = s.fundedRewards + amount
      omega
  · simp [fund, ready] at accepted

def advance (s : Ledger) (nextSlot : Nat) : Option Ledger :=
  if s.slot ≤ nextSlot then some { s with slot := nextSlot } else none

theorem advance_preserves {s post : Ledger} {nextSlot : Nat}
    (valid : Valid s) (accepted : advance s nextSlot = some post) :
    Valid post ∧ s.slot ≤ post.slot ∧ post.terms = s.terms ∧ post.book = s.book := by
  by_cases h : s.slot ≤ nextSlot
  · have eq : { s with slot := nextSlot } = post :=
      Option.some.inj (by simpa only [advance, if_pos h] using accepted)
    subst post
    exact ⟨valid, h, rfl, rfl⟩
  · simp [advance, h] at accepted

def newEntry (s : Ledger) (owner amount : Nat) : Entry :=
  ⟨owner, amount, s.slot⟩

abbrev DepositReady (s : Ledger) (signed : Bool) (owner amount : Nat) : Prop :=
  Valid s ∧ signed = true ∧ s.terms.startSlot ≤ s.slot ∧
  s.slot < s.terms.endSlot ∧ 0 < s.terms.rateDen ∧ 0 < amount ∧
  s.principalBalance + amount < U64_LIMIT ∧
  reserved s.terms (newEntry s owner amount) ≤ s.freeRewards

def afterDeposit (s : Ledger) (owner amount : Nat) : Ledger :=
  let p := newEntry s owner amount
  { s with book := s.book ++ [some p]
           principalBalance := s.principalBalance + amount
           freeRewards := s.freeRewards - reserved s.terms p }

def deposit (s : Ledger) (signed : Bool) (owner amount : Nat) : Option Ledger :=
  if DepositReady s signed owner amount then some (afterDeposit s owner amount) else none

theorem deposit_progress (s : Ledger) (signed : Bool) (owner amount : Nat)
    (ready : DepositReady s signed owner amount) :
    deposit s signed owner amount = some (afterDeposit s owner amount) := by
  simp only [deposit, if_pos ready]

theorem deposit_preserves {s post : Ledger} {signed : Bool} {owner amount : Nat}
    (accepted : deposit s signed owner amount = some post) :
    Valid post ∧ post.rewardBalance = s.rewardBalance ∧
      post.terms = s.terms ∧ signed = true := by
  by_cases ready : DepositReady s signed owner amount
  · have eq : afterDeposit s owner amount = post :=
      Option.some.inj (by simpa only [deposit, if_pos ready] using accepted)
    subst post
    rcases ready with ⟨⟨⟨hp, hr, hf⟩, _hpb, hrb⟩, hsign, _, _, _, _, hcap, hreserve⟩
    refine ⟨⟨⟨?_, ?_, hf⟩, hcap, hrb⟩, rfl, rfl, hsign⟩
    · change s.principalBalance + amount =
        claims Entry.principal (s.book ++ [some (newEntry s owner amount)])
      rw [claims_append_one]
      change s.principalBalance + amount = claims Entry.principal s.book + amount
      omega
    · change s.rewardBalance = s.freeRewards - reserved s.terms (newEntry s owner amount) +
        claims (reserved s.terms) (s.book ++ [some (newEntry s owner amount)])
      rw [claims_append_one]
      omega
  · simp [deposit, ready] at accepted

theorem deposit_cannot_overreserve (s : Ledger) (signed : Bool) (owner amount : Nat)
    (excess : s.freeRewards < reserved s.terms (newEntry s owner amount)) :
    deposit s signed owner amount = none := by
  have notReady : ¬ DepositReady s signed owner amount := by
    intro h
    rcases h with ⟨_, _, _, _, _, _, _, hreserve⟩
    omega
  simp [deposit, notReady]

theorem deposit_allocates_new_id {s post : Ledger} {signed : Bool} {owner amount : Nat}
    (accepted : deposit s signed owner amount = some post) :
    lookup post.book s.book.length = some (newEntry s owner amount) ∧
      post.book.length = s.book.length + 1 := by
  by_cases ready : DepositReady s signed owner amount
  · have eq : afterDeposit s owner amount = post :=
      Option.some.inj (by simpa only [deposit, if_pos ready] using accepted)
    subst post
    exact ⟨append_new_id _ _, by simp [afterDeposit]⟩
  · simp [deposit, ready] at accepted

theorem deposit_isolates_existing {s post : Ledger} {signed : Bool} {owner amount id : Nat}
    (accepted : deposit s signed owner amount = some post) (old : id < s.book.length) :
    lookup post.book id = lookup s.book id := by
  by_cases ready : DepositReady s signed owner amount
  · have eq : afterDeposit s owner amount = post :=
      Option.some.inj (by simpa only [deposit, if_pos ready] using accepted)
    subst post
    exact append_preserves_old _ _ _ old
  · simp [deposit, ready] at accepted

structure Payout where
  principal : Nat
  reward : Nat
  deriving Repr

def payoutOf (s : Ledger) (p : Entry) : Payout :=
  ⟨p.principal, earned s.terms p s.slot⟩

def afterExit (s : Ledger) (id : Nat) (p : Entry) : Ledger :=
  let r := earned s.terms p s.slot
  { s with book := clearAt s.book id
           principalBalance := s.principalBalance - p.principal
           rewardBalance := s.rewardBalance - r
           freeRewards := s.freeRewards + (reserved s.terms p - r)
           paidRewards := s.paidRewards + r }

abbrev ExitReady (s : Ledger) (p : Entry) (signed : Bool) (owner : Nat) : Prop :=
  Valid s ∧ signed = true ∧ p.ownerId = owner ∧ p.openedSlot ≤ s.slot

/-- One settlement, at any later slot including early exit. No admin bypass,
intermediate reward claims or new-deposit dependency. Closed IDs are tombstones. -/
def withdraw (s : Ledger) (signed : Bool) (id owner : Nat) : Option (Payout × Ledger) :=
  match lookup s.book id with
  | none => none
  | some p =>
    if ExitReady s p signed owner then some (payoutOf s p, afterExit s id p) else none

theorem withdraw_description {s post : Ledger} {id owner : Nat} {signed : Bool} {pay : Payout}
    (accepted : withdraw s signed id owner = some (pay, post)) :
    ∃ p, lookup s.book id = some p ∧ ExitReady s p signed owner ∧
      pay = payoutOf s p ∧ post = afterExit s id p := by
  cases found : lookup s.book id with
  | none => simp [withdraw, found] at accepted
  | some p =>
    by_cases ready : ExitReady s p signed owner
    · have eq : (payoutOf s p, afterExit s id p) = (pay, post) :=
        Option.some.inj (by simpa only [withdraw, found, if_pos ready] using accepted)
      exact ⟨p, rfl, ready, (congrArg Prod.fst eq).symm, (congrArg Prod.snd eq).symm⟩
    · simp [withdraw, found, ready] at accepted

theorem withdraw_wrong_owner (s : Ledger) (id owner : Nat) (signed : Bool) (p : Entry)
    (found : lookup s.book id = some p) (wrong : p.ownerId ≠ owner) :
    withdraw s signed id owner = none := by
  have no : ¬ ExitReady s p signed owner := fun h => wrong h.2.2.1
  simp [withdraw, found, no]

theorem unsigned_withdraw_rejected (s : Ledger) (id owner : Nat) :
    withdraw s false id owner = none := by
  cases found : lookup s.book id with
  | none => simp [withdraw, found]
  | some p => simp [withdraw, found, ExitReady]

/-- Every recognized owner with a valid modeled ledger can exit after opening,
even with zero free rewards or after expiry. This is not chain-level liveness. -/
theorem withdraw_progress (s : Ledger) (id owner : Nat) (p : Entry)
    (found : lookup s.book id = some p) (valid : Valid s)
    (who : p.ownerId = owner) (timeOk : p.openedSlot ≤ s.slot) :
    withdraw s true id owner = some (payoutOf s p, afterExit s id p) := by
  have ready : ExitReady s p true owner := ⟨valid, rfl, who, timeOk⟩
  simp only [withdraw, found, if_pos ready]

theorem exit_assets_cover (s : Ledger) (id : Nat) (p : Entry)
    (valid : Valid s) (found : lookup s.book id = some p) :
    p.principal ≤ s.principalBalance ∧ earned s.terms p s.slot ≤ s.rewardBalance := by
  rcases valid with ⟨⟨hp, hr, _hf⟩, _, _⟩
  have hP := claims_clear Entry.principal s.book id p found
  have hR := claims_clear (reserved s.terms) s.book id p found
  have hE := earned_le_reserved s.terms p s.slot
  exact ⟨by omega, by omega⟩

theorem withdraw_preserves {s post : Ledger} {id owner : Nat} {signed : Bool} {pay : Payout}
    (accepted : withdraw s signed id owner = some (pay, post)) :
    Valid post ∧ post.terms = s.terms ∧ signed = true := by
  obtain ⟨p, found, ready, _payment, postEq⟩ := withdraw_description accepted
  subst post
  rcases ready with ⟨⟨⟨hp, hr, hf⟩, hpb, hrb⟩, hsign, _, _⟩
  have hP := claims_clear Entry.principal s.book id p found
  have hR := claims_clear (reserved s.terms) s.book id p found
  have hE := earned_le_reserved s.terms p s.slot
  refine ⟨⟨⟨?_, ?_, ?_⟩, ?_, ?_⟩, rfl, hsign⟩
  · change s.principalBalance - p.principal = claims Entry.principal (clearAt s.book id)
    omega
  · change s.rewardBalance - earned s.terms p s.slot =
      s.freeRewards + (reserved s.terms p - earned s.terms p s.slot) +
        claims (reserved s.terms) (clearAt s.book id)
    omega
  · change s.rewardBalance - earned s.terms p s.slot +
      (s.paidRewards + earned s.terms p s.slot) = s.fundedRewards
    omega
  · exact Nat.lt_of_le_of_lt (Nat.sub_le _ _) hpb
  · exact Nat.lt_of_le_of_lt (Nat.sub_le _ _) hrb

theorem withdraw_exact_payment {s post : Ledger} {id owner : Nat} {signed : Bool} {pay : Payout}
    (accepted : withdraw s signed id owner = some (pay, post)) (p : Entry)
    (found : lookup s.book id = some p) :
    pay.principal = p.principal ∧ pay.reward = earned s.terms p s.slot ∧
      pay.reward ≤ reserved s.terms p ∧
      post.principalBalance + pay.principal = s.principalBalance ∧
      post.rewardBalance + pay.reward = s.rewardBalance := by
  obtain ⟨q, hq, ready, payment, postEq⟩ := withdraw_description accepted
  have eq : p = q := Option.some.inj (found.symm.trans hq)
  subst q
  have cover := exit_assets_cover s id p ready.1 found
  subst pay
  subst post
  exact ⟨rfl, rfl, earned_le_reserved s.terms p s.slot,
    Nat.sub_add_cancel cover.1, Nat.sub_add_cancel cover.2⟩

theorem withdraw_no_double_redemption {s post : Ledger} {id owner : Nat} {signed : Bool} {pay : Payout}
    (accepted : withdraw s signed id owner = some (pay, post)) (anotherOwner : Nat) (anotherSigned : Bool) :
    withdraw post anotherSigned id anotherOwner = none ∧ post.book.length = s.book.length := by
  obtain ⟨p, _found, _ready, _payment, postEq⟩ := withdraw_description accepted
  subst post
  exact ⟨by simp [withdraw, afterExit, clear_same], clear_length _ _⟩

theorem withdraw_isolates_other {s post : Ledger} {id owner other : Nat} {signed : Bool} {pay : Payout}
    (accepted : withdraw s signed id owner = some (pay, post)) (distinct : id ≠ other) :
    lookup post.book other = lookup s.book other := by
  obtain ⟨p, _found, _ready, _payment, postEq⟩ := withdraw_description accepted
  subst post
  exact clear_other _ _ _ distinct

theorem paid_rewards_bounded (s : Ledger) (valid : Valid s) :
    s.paidRewards ≤ s.fundedRewards := by
  have h := valid.1.2.2
  omega

end ThusFarmLedger
