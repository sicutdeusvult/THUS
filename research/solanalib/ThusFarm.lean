import ThusMachine

/-! First Farm accounting kernel: one active position, distinct modeled vault
balances, one settlement on exit. No token runtime or public-key authentication
is modeled; signed/owner are inputs from a future validated boundary. -/
namespace ThusFarm
open Solanalib.Runtime

structure Config where
  startSlot : Nat
  endSlot : Nat
  rateNum : Nat
  rateDen : Nat
  deriving Repr, DecidableEq

structure Position where
  owner : Nat
  nonce : Nat
  principal : Nat
  opened : Nat
  reserved : Nat
  deriving Repr, DecidableEq

structure Vault where
  principalBalance : Nat
  rewardBalance : Nat
  freeRewards : Nat
  nextNonce : Nat
  position : Option Position
  deriving Repr, DecidableEq

def emptyVault : Vault := ⟨0, 0, 0, 0, none⟩

def principalDue (s : Vault) : Nat :=
  match s.position with
  | none => 0
  | some p => p.principal

def committedDue (s : Vault) : Nat :=
  match s.position with
  | none => 0
  | some p => p.reserved

abbrev Solvent (s : Vault) : Prop :=
  s.principalBalance = principalDue s ∧
  s.rewardBalance = s.freeRewards + committedDue s

def reward (c : Config) (principal opened now : Nat) : Nat :=
  principal * c.rateNum * (min now c.endSlot - opened) / c.rateDen

theorem reward_rounds_down (c : Config) (principal opened now : Nat)
    (hd : 0 < c.rateDen) :
    reward c principal opened now * c.rateDen ≤
      principal * c.rateNum * (min now c.endSlot - opened) ∧
    principal * c.rateNum * (min now c.endSlot - opened) <
      (reward c principal opened now + 1) * c.rateDen := by
  constructor
  · exact Nat.div_mul_le_self _ _
  · apply (Nat.div_lt_iff_lt_mul hd).1
    change reward c principal opened now < reward c principal opened now + 1
    omega

theorem reward_bounded (c : Config) (principal opened now : Nat) :
    reward c principal opened now ≤ reward c principal opened c.endSlot := by
  unfold reward
  rw [Nat.min_self]
  apply Nat.div_le_div_right
  exact Nat.mul_le_mul_left _ (Nat.sub_le_sub_right (Nat.min_le_right now c.endSlot) opened)

theorem empty_solvent : Solvent emptyVault := by decide

abbrev FundReady (s : Vault) (amount : Nat) : Prop :=
  Solvent s ∧ 0 < amount ∧ s.rewardBalance + amount < U64_LIMIT

def funded (s : Vault) (amount : Nat) : Vault :=
  { s with rewardBalance := s.rewardBalance + amount,
           freeRewards := s.freeRewards + amount }

def fund (s : Vault) (amount : Nat) : Option Vault :=
  if FundReady s amount then some (funded s amount) else none

theorem fund_preserves {s t : Vault} {amount : Nat}
    (h : fund s amount = some t) : Solvent t := by
  by_cases ready : FundReady s amount
  · have eq : funded s amount = t :=
      Option.some.inj (by simpa only [fund, if_pos ready] using h)
    subst t
    rcases ready with ⟨⟨hp, hr⟩, _, _⟩
    constructor
    · exact hp
    · change s.rewardBalance + amount = s.freeRewards + amount + committedDue s
      omega
  · simp [fund, ready] at h

abbrev DepositReady (c : Config) (s : Vault) (signed : Bool)
    (principal slot : Nat) : Prop :=
  Solvent s ∧ s.position = none ∧ signed = true ∧
  c.startSlot ≤ slot ∧ slot < c.endSlot ∧ 0 < c.rateDen ∧
  0 < principal ∧ principal < U64_LIMIT ∧
  s.nextNonce + 1 < U64_LIMIT ∧
  reward c principal slot c.endSlot ≤ s.freeRewards

def deposited (c : Config) (s : Vault) (owner principal slot : Nat) : Vault :=
  let reserved := reward c principal slot c.endSlot
  { s with principalBalance := principal,
           freeRewards := s.freeRewards - reserved,
           nextNonce := s.nextNonce + 1,
           position := some ⟨owner, s.nextNonce, principal, slot, reserved⟩ }

def deposit (c : Config) (s : Vault) (signed : Bool)
    (owner principal slot : Nat) : Option Vault :=
  if DepositReady c s signed principal slot then
    some (deposited c s owner principal slot)
  else none

theorem deposit_preserves {c : Config} {s t : Vault} {signed : Bool}
    {owner principal slot : Nat}
    (h : deposit c s signed owner principal slot = some t) :
    Solvent t ∧ t.rewardBalance = s.rewardBalance := by
  by_cases ready : DepositReady c s signed principal slot
  · have eq : deposited c s owner principal slot = t :=
      Option.some.inj (by simpa only [deposit, if_pos ready] using h)
    subst t
    rcases ready with ⟨⟨_, hr⟩, hempty, _, _, _, _, _, _, _, hreserve⟩
    have hr' : s.rewardBalance = s.freeRewards := by
      simpa [committedDue, hempty] using hr
    refine ⟨⟨rfl, ?_⟩, rfl⟩
    change s.rewardBalance = s.freeRewards - reward c principal slot c.endSlot +
      reward c principal slot c.endSlot
    omega
  · simp [deposit, ready] at h

structure Settlement where
  after : Vault
  principalPaid : Nat
  rewardPaid : Nat
  deriving Repr, DecidableEq

abbrev ExitReady (c : Config) (s : Vault) (p : Position)
    (signed : Bool) (owner nonce slot : Nat) : Prop :=
  Solvent s ∧ signed = true ∧ owner = p.owner ∧ nonce = p.nonce ∧
  p.opened ≤ slot ∧ reward c p.principal p.opened slot ≤ p.reserved

def settled (c : Config) (s : Vault) (p : Position) (slot : Nat) : Settlement :=
  let earned := reward c p.principal p.opened slot
  ⟨{ s with principalBalance := 0,
            rewardBalance := s.rewardBalance - earned,
            freeRewards := s.freeRewards + (p.reserved - earned),
            position := none }, p.principal, earned⟩

def exit (c : Config) (s : Vault) (signed : Bool)
    (owner nonce slot : Nat) : Option Settlement :=
  match s.position with
  | none => none
  | some p =>
    if ExitReady c s p signed owner nonce slot then some (settled c s p slot)
    else none

theorem exit_preserves {c : Config} {s : Vault} {p : Position}
    {owner nonce slot : Nat} {signed : Bool} {out : Settlement}
    (hp : s.position = some p)
    (h : exit c s signed owner nonce slot = some out) :
    Solvent out.after ∧ out.principalPaid = p.principal ∧
    out.rewardPaid = reward c p.principal p.opened slot ∧
    out.after.rewardBalance + out.rewardPaid = s.rewardBalance ∧
    out.after.principalBalance + out.principalPaid = s.principalBalance ∧
    signed = true ∧ owner = p.owner ∧ nonce = p.nonce ∧
    out.after.position = none ∧ out.after.nextNonce = s.nextNonce := by
  by_cases ready : ExitReady c s p signed owner nonce slot
  · have eq : settled c s p slot = out :=
      Option.some.inj (by simpa only [exit, hp, if_pos ready] using h)
    subst out
    rcases ready with ⟨⟨hprincipal, hreward⟩, hsign, howner, hnonce, _, hbound⟩
    have hprincipal' : s.principalBalance = p.principal := by
      simpa [principalDue, hp] using hprincipal
    have hreward' : s.rewardBalance = s.freeRewards + p.reserved := by
      simpa [committedDue, hp] using hreward
    refine ⟨⟨rfl, ?_⟩, rfl, rfl, ?_, ?_, hsign, howner, hnonce, rfl, rfl⟩
    · change s.rewardBalance - reward c p.principal p.opened slot =
        s.freeRewards + (p.reserved - reward c p.principal p.opened slot) + 0
      omega
    · change s.rewardBalance - reward c p.principal p.opened slot +
        reward c p.principal p.opened slot = s.rewardBalance
      omega
    · change 0 + p.principal = s.principalBalance
      omega
  · simp [exit, hp, ready] at h

/-- Valid funded position, actual owner and monotone slot: settlement does not
require free rewards, a new deposit, or a slot before farm end. -/
theorem exit_progress (c : Config) (s : Vault) (p : Position) (slot : Nat)
    (hp : s.position = some p) (hs : Solvent s)
    (hr : p.reserved = reward c p.principal p.opened c.endSlot)
    (ht : p.opened ≤ slot) :
    exit c s true p.owner p.nonce slot = some (settled c s p slot) := by
  have hb : reward c p.principal p.opened slot ≤ p.reserved := by
    rw [hr]
    exact reward_bounded c p.principal p.opened slot
  have ready : ExitReady c s p true p.owner p.nonce slot :=
    ⟨hs, rfl, rfl, rfl, ht, hb⟩
  simp [exit, hp, ready]

theorem empty_exit_rejected (c : Config) (s : Vault) (signed : Bool)
    (owner nonce slot : Nat) (h : s.position = none) :
    exit c s signed owner nonce slot = none := by simp [exit, h]

def demoConfig : Config := ⟨10, 20, 1, 100⟩
def demoVault : Vault := ⟨100, 10, 0, 1, some ⟨7, 0, 100, 10, 10⟩⟩
example : fund emptyVault 10 = some ⟨0, 10, 10, 0, none⟩ := by decide
example : deposit demoConfig ⟨0, 10, 10, 0, none⟩ true 7 100 10 = some demoVault := by decide
example : deposit demoConfig ⟨0, 9, 9, 0, none⟩ true 7 100 10 = none := by decide
example : exit demoConfig demoVault true 7 0 15 =
    some ⟨⟨0, 5, 5, 1, none⟩, 100, 5⟩ := by decide
example : exit demoConfig demoVault true 7 0 30 =
    some ⟨⟨0, 0, 0, 1, none⟩, 100, 10⟩ := by decide
example : exit demoConfig demoVault false 7 0 30 = none := by decide
example : exit demoConfig demoVault true 8 0 30 = none := by decide
example : exit demoConfig demoVault true 7 1 30 = none := by decide
example : exit demoConfig demoVault true 7 0 9 = none := by decide
example : exit demoConfig ⟨0, 5, 5, 1, none⟩ true 7 0 16 = none := by decide
end ThusFarm
