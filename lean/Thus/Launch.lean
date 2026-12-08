/-
THUS · a launch: what a creator states, what must be true of it, and what follows.

  `Launch`     the definition a creator writes: a name, a ticker, a tax, and the modules they pick
  `Valid`      everything the modules' theorems ask of a launch's numbers; a yes or no that Lean works out
  `plan`       the numbers that go on chain for it
  `Promises`   everything THUS promises about a coin launched from a valid definition
  `thus`       the one theorem: stated and valid, thus every promise holds

  `OnChain`        what a launch must also be to go on chain as it is: one wallet paid, no Guard, a creator's side in whole percent
  `ChainPromises`  what THUS promises of the pool such a launch is written into
  `thus_onchain`   stated, valid and fit for the chain, thus those hold too

A launch certificate is three lines on top of this file, and two more for a coin on chain:

  def launch : Launch := { … }
  theorem stated : launch.Valid := by decide
  theorem proven : Promises launch := thus launch stated
  theorem onchain : launch.OnChain := by decide
  theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain
-/
import Thus.Block0
import Thus.Shield
import Thus.Shares
import Thus.Guard
import Thus.Vault
import Thus.Graduation

namespace Thus

/-- Every coin has the same supply: a billion coins. -/
def supply : Nat := 1000000000

/-- The supply in raw units: every coin has six decimals. -/
def supplyRaw : Nat := supply * 1000000

/-- The taxes a coin can carry, in basis points: 0.25% to 10%. -/
def taxMenu : List Nat := [25, 50, 100, 150, 200, 250, 300, 400, 500, 1000]

/-- The Shields: none, or 10, 20 or 30 minutes. -/
def shieldMenu : List Nat := [0, 10, 20, 30]

/-- The Guard's caps, in basis points of the supply a wallet: none, or 1%, 2% or 5%. -/
def guardMenu : List Nat := [0, 100, 200, 500]

/-- The most wallets a coin's fee share can be split between. -/
def maxWallets : Nat := 8

/-- The most the platform can take of a raise at graduation, in percent: half. -/
def maxRaiseFee : Nat := 50

/-- What a creator states. -/
structure Launch where
  /-- The coin's name. -/
  name : String
  /-- Its ticker. -/
  ticker : String
  /-- The tax on every trade after the creation block, in basis points. -/
  tax : Nat
  /-- The Shield, in minutes; 0 is none. -/
  shield : Nat := 0
  /-- The Guard's cap a wallet, in basis points of the supply; 0 is none. -/
  guard : Nat := 0
  /-- The weights the creator's side of the fee is split by, one a wallet. -/
  shares : List Nat := [1]
  /-- The creator's side: its share of what THUS claims from the pool, in basis points. The rest is the platform's. -/
  creatorSide : Nat := 8000
  /-- What the whole supply is worth where the curve opens, in lamports of SOL. -/
  openCap : Nat := 50000000000
  /-- What the whole supply is worth where the coin graduates, in lamports of SOL. -/
  gradCap : Nat := 450000000000
  /-- What the platform takes of the raise at graduation, in percent. -/
  raiseFee : Nat := 0

namespace Launch

/-- How many wallets share the creator's side. -/
def count (l : Launch) : Nat := l.shares.length

/-- The weight of wallet `i`. -/
def weight (l : Launch) : Nat → Nat := nth l.shares

/-- The share of wallet `i`, in basis points: its weight of the whole, by the one rule of `Thus.Shares`. -/
def share (l : Launch) : Nat → Nat := Shares.normalized l.weight l.count

/-- Stated well: everything the modules' theorems ask of a launch's numbers. -/
def Valid (l : Launch) : Prop :=
  l.tax ∈ taxMenu ∧ l.shield ∈ shieldMenu ∧ l.guard ∈ guardMenu ∧
  0 < l.count ∧ l.count ≤ maxWallets ∧ 0 < sumTo l.weight l.count ∧ (∀ i, i < l.count → 0 < l.share i) ∧
  l.creatorSide ≤ 10000 ∧ 0 < l.openCap ∧ l.openCap < l.gradCap ∧ l.raiseFee ≤ maxRaiseFee

instance (l : Launch) : Decidable l.Valid := by
  unfold Valid
  infer_instance

/-- Fit for the chain as it is: the pool pays one creator, so one wallet is paid; the Guard is a model, not a program on chain
yet, so there is none; and the pool holds the creator's side in whole percent. -/
def OnChain (l : Launch) : Prop :=
  l.count = 1 ∧ l.guard = 0 ∧ l.creatorSide % 100 = 0

instance (l : Launch) : Decidable l.OnChain := by
  unfold OnChain
  infer_instance

end Launch

/-- What goes on chain for a launch: the pool's fee schedule, the Guard's cap and the shares. -/
structure Plan where
  /-- The schedule's shape: linear (Block 0 alone) or exponential (a Shield). -/
  linear : Bool
  /-- The fee numerator the schedule starts at. A basis point is 100000 of it. -/
  cliff : Nat
  /-- How many periods the schedule has. -/
  periods : Nat
  /-- How long a period is: in blocks when `slotClock`, in seconds otherwise. -/
  frequency : Nat
  /-- What a period takes off. -/
  reduction : Nat
  /-- Whether the schedule counts blocks (Block 0 alone) or seconds (a Shield). -/
  slotClock : Bool
  /-- The pool program's one exception to its schedule, a first swap at the lowest fee: always off. -/
  firstSwapAtMinFee : Bool
  /-- The most a wallet may hold, in raw units; 0 when the coin has no Guard. -/
  guardCap : Nat
  /-- The shares of the creator's side, in basis points, in the order of the list. -/
  shares : List Nat
  /-- The creator's part of every fee the pool collects after Meteora's own part, in percent. The rest is the platform's. -/
  creatorFeePct : Nat
  /-- The creator's part of the graduated pool's liquidity, in percent: locked for good. -/
  creatorLockedLp : Nat
  /-- The platform's part of the graduated pool's liquidity, in percent: locked for good. -/
  platformLockedLp : Nat
  /-- The fee of the pool the coin graduates into, in basis points. -/
  graduatedFee : Nat
  /-- What the whole supply is worth where the curve opens, in lamports of SOL. -/
  openCap : Nat
  /-- What the whole supply is worth where the coin graduates, in lamports of SOL. -/
  gradCap : Nat
  /-- What the platform takes of the raise at graduation, in percent. -/
  raiseFee : Nat
  /-- The supply in raw units. It is minted once, and nobody can mint more or change the coin afterwards. -/
  supplyRaw : Nat

/-- The fee numerator a plan's schedule holds in a period. -/
def Plan.feeAt (p : Plan) (period : Nat) : Nat := Schedule.feeAt p.linear p.cliff p.periods p.reduction period

/-- Block 0 alone: 88% for one period of one block, then the tax. -/
def block0Plan (l : Launch) : Plan :=
  { linear := true, cliff := Block0.bps * 100000, periods := 1, frequency := 1, reduction := (Block0.bps - l.tax) * 100000,
    slotClock := true, firstSwapAtMinFee := false, guardCap := Guard.maxRaw supplyRaw l.guard,
    shares := (List.range l.count).map l.share,
    creatorFeePct := l.creatorSide / 100, creatorLockedLp := l.creatorSide / 100, platformLockedLp := 100 - l.creatorSide / 100,
    graduatedFee := l.tax, openCap := l.openCap, gradCap := l.gradCap, raiseFee := l.raiseFee, supplyRaw := supplyRaw }

/-- A Shield: 88% falling to the tax, a step a minute. -/
def shieldPlan (l : Launch) (s : Shield.Entry) : Plan :=
  { linear := false, cliff := s.cliff, periods := s.periods, frequency := 60, reduction := s.reduction,
    slotClock := false, firstSwapAtMinFee := false, guardCap := Guard.maxRaw supplyRaw l.guard,
    shares := (List.range l.count).map l.share,
    creatorFeePct := l.creatorSide / 100, creatorLockedLp := l.creatorSide / 100, platformLockedLp := 100 - l.creatorSide / 100,
    graduatedFee := l.tax, openCap := l.openCap, gradCap := l.gradCap, raiseFee := l.raiseFee, supplyRaw := supplyRaw }

/-- The plan of a launch. -/
def plan (l : Launch) : Plan :=
  match Shield.find l.tax l.shield with
  | some s => shieldPlan l s
  | none => block0Plan l

/-- Everything THUS promises about a coin launched from the definition `l`. -/
structure Promises (l : Launch) : Prop where
  /-- Block 0 · The creation block pays 88%. -/
  creation_block_pays_88 : (plan l).feeAt 0 = 8800 * 100000
  /-- Block 0 · Nobody skips it: the pool's first-swap exception is off. -/
  nobody_skips_block0 : (plan l).firstSwapAtMinFee = false
  /-- Block 0 · The tax is under Block 0's 88%. -/
  tax_is_under_block0 : l.tax < Block0.bps
  /-- Block 0 · A buyer in the creation block keeps at most 12% of what they put in. -/
  block0_keeps_at_most_12 : ∀ amount, Fee.net amount Block0.bps * 25 ≤ amount * 3
  /-- Schedule · No trade ever pays more than Block 0 does. -/
  never_above_block0 : ∀ p, (plan l).feeAt p ≤ 8800 * 100000
  /-- Schedule · The fee only falls. -/
  fee_only_falls : ∀ p q, p ≤ q → (plan l).feeAt q ≤ (plan l).feeAt p
  /-- Schedule · It ends at the tax: never under it, and at most 1.2 basis points over. -/
  ends_at_the_tax :
    l.tax * 100000 ≤ (plan l).feeAt (plan l).periods ∧ (plan l).feeAt (plan l).periods < l.tax * 100000 + 120000
  /-- Schedule · And stays there. -/
  stays_at_the_tax : ∀ p, (plan l).periods ≤ p → (plan l).feeAt p = (plan l).feeAt (plan l).periods
  /-- Schedule · Without a Shield, the very next block pays exactly the tax. -/
  next_block_pays_the_tax : l.shield = 0 → ∀ p, 1 ≤ p → (plan l).feeAt p = l.tax * 100000
  /-- Shield · A Shield lasts the minutes that were chosen, a step a minute. -/
  shield_lasts_its_minutes : l.shield ≠ 0 → (plan l).periods = l.shield ∧ (plan l).frequency = 60 ∧ (plan l).linear = false
  /-- Fee · Whatever the schedule holds, the fee is never more than the trade. -/
  fee_never_exceeds_the_trade : ∀ amount p, Fee.ofNumerator amount ((plan l).feeAt p) ≤ amount
  /-- Fee · The parts of a fee are the whole fee. -/
  fee_parts_are_the_fee : ∀ amount bps named,
    Fee.trading amount bps + Fee.protocol amount bps named + Fee.referral amount bps named = Fee.total amount bps
  /-- Shares · The shares add up to exactly 100%. -/
  shares_are_the_whole : sumTo l.share l.count = 10000
  /-- Shares · Every wallet on the list has a share. -/
  every_wallet_has_a_share : ∀ i, i < l.count → 0 < l.share i
  /-- Shares · The wallets are paid exactly what there is to pay, to the unit. -/
  payouts_are_exact : ∀ amount, sumTo (Shares.payout amount l.share l.count) l.count = amount
  /-- Shares · The creator's side and the platform's side are the whole claim, and the creator's side is never more than it. -/
  sides_are_the_claim : ∀ claimed,
    Shares.creatorSide claimed l.creatorSide + Shares.platformSide claimed l.creatorSide = claimed ∧
    Shares.creatorSide claimed l.creatorSide ≤ claimed
  /-- Shares · The plan carries these shares, in this order. -/
  plan_carries_the_shares : (plan l).shares = (List.range l.count).map l.share
  /-- Vault · Whatever comes in and whoever is paid, in any order, what the wallets are owed is covered by what is held. -/
  vault_is_always_solvent : ∀ actions,
    sumTo (fun i => Vault.owed (Vault.run (Vault.fresh l.count l.share) actions) i) (Vault.run (Vault.fresh l.count l.share) actions).count
      ≤ (Vault.run (Vault.fresh l.count l.share) actions).balance
  /-- Guard · The cap in the plan is the stated share of the supply, and never more than the supply. -/
  guard_cap_is_the_share :
    (plan l).guardCap = Guard.maxRaw supplyRaw l.guard ∧ Guard.maxRaw supplyRaw l.guard ≤ supplyRaw
  /-- Guard · Whatever is tried, in whatever order, no wallet ever holds more than the cap. -/
  no_wallet_over_the_cap : ∀ attempts, (Guard.run (plan l).guardCap Guard.nothing attempts).total ≤ (plan l).guardCap

/-- What THUS promises of the pool a launch is written into, when the launch is fit for the chain. -/
structure ChainPromises (l : Launch) : Prop where
  /-- Chain · The creator's side is written into the pool: the pool itself keeps that part of every fee for the creator. -/
  creator_side_is_in_the_pool : (plan l).creatorFeePct * 100 = l.creatorSide ∧ (plan l).creatorFeePct ≤ 100
  /-- Chain · One wallet is paid the creator's side, and it is paid all of it. -/
  one_wallet_is_paid : l.count = 1 ∧ l.share 0 = 10000
  /-- Chain · All of the graduated pool's liquidity is locked for good, shared the way the fees are. -/
  liquidity_is_locked :
    (plan l).creatorLockedLp + (plan l).platformLockedLp = 100 ∧ (plan l).creatorLockedLp = (plan l).creatorFeePct
  /-- Chain · After graduation the pool charges the coin's own tax. -/
  graduated_fee_is_the_tax : (plan l).graduatedFee = l.tax ∧ 25 ≤ (plan l).graduatedFee ∧ (plan l).graduatedFee ≤ 1000
  /-- Chain · The coin graduates above where it opens. -/
  graduates_above_open : 0 < (plan l).openCap ∧ (plan l).openCap < (plan l).gradCap
  /-- Chain · At graduation the platform takes at most its stated part of the raise. Meteora's program keeps 0.2% of the rest, rounded down. The pool locks what is left. -/
  raise_fee_is_capped : ∀ raised,
    Graduation.raiseFee raised (plan l).raiseFee * 100 ≤ raised * (plan l).raiseFee ∧
    Graduation.raiseFee raised (plan l).raiseFee + Graduation.meteoraPart (Graduation.poolPart raised (plan l).raiseFee) +
    Graduation.locked raised (plan l).raiseFee = raised ∧
    Graduation.poolPart raised (plan l).raiseFee * 9980 ≤ Graduation.locked raised (plan l).raiseFee * 10000
  /-- Chain · The supply is a billion coins of six decimals. -/
  supply_is_a_billion : (plan l).supplyRaw = 1000000000 * 1000000

/-- A tax on the menu is between 0.25% and 10%. -/
theorem tax_in_range (t : Nat) (h : t ∈ taxMenu) : 25 ≤ t ∧ t ≤ 1000 := by
  simp [taxMenu] at h
  omega

/-- A cap on the menu is at most 5%. -/
theorem guard_in_range (g : Nat) (h : g ∈ guardMenu) : g ≤ 500 := by
  simp [guardMenu] at h
  omega

/-- A Shield that is on is 10, 20 or 30 minutes. -/
theorem shield_minutes (m : Nat) (h : m ∈ shieldMenu) (h0 : m ≠ 0) : m ∈ [10, 20, 30] := by
  simp [shieldMenu] at h
  simp
  omega

/-- For every tax on the menu and every length, there is a Shield. -/
theorem every_choice_has_a_shield : ∀ t ∈ taxMenu, ∀ m ∈ [10, 20, 30], (Shield.find t m).isSome = true := by
  decide +kernel

theorem plan_of_none (l : Launch) (h : Shield.find l.tax l.shield = none) : plan l = block0Plan l := by
  simp only [plan, h]

theorem plan_of_some (l : Launch) (s : Shield.Entry) (h : Shield.find l.tax l.shield = some s) : plan l = shieldPlan l s := by
  simp only [plan, h]

/-- Whatever the plan, it starts at Block 0's 88%. -/
theorem plan_cliff (l : Launch) : (plan l).cliff = 8800 * 100000 := by
  cases hf : Shield.find l.tax l.shield with
  | none =>
    rw [plan_of_none l hf]
    rfl
  | some s =>
    rw [plan_of_some l s hf]
    exact Shield.every_shield_starts_at_88 s (Shield.find_is_on_the_menu l.tax l.shield s hf).1

/-- Stated and valid, thus every promise holds. -/
theorem thus (l : Launch) (h : l.Valid) : Promises l := by
  obtain ⟨htax, hshield, hguard, hpos, _, hsum, hall, hside, _, _, _⟩ := h
  have ht : 25 ≤ l.tax ∧ l.tax ≤ 1000 := tax_in_range l.tax htax
  have hcliff : (plan l).cliff = 8800 * 100000 := plan_cliff l
  have hstart : (plan l).feeAt 0 = 8800 * 100000 := by
    have h0 := Schedule.starts_at_peak (plan l).linear (plan l).cliff (plan l).periods (plan l).reduction
    show Schedule.feeAt (plan l).linear (plan l).cliff (plan l).periods (plan l).reduction 0 = 8800 * 100000
    omega
  have habove : ∀ p, (plan l).feeAt p ≤ 8800 * 100000 := by
    intro p
    have h0 := Schedule.never_above_peak (plan l).linear (plan l).cliff (plan l).periods (plan l).reduction p
    show Schedule.feeAt (plan l).linear (plan l).cliff (plan l).periods (plan l).reduction p ≤ 8800 * 100000
    omega
  obtain ⟨m, hm⟩ : ∃ m, l.count = m + 1 := ⟨l.count - 1, by omega⟩
  have hwhole : sumTo l.share l.count = 10000 := by
    have h1 : 0 < sumTo l.weight (m + 1) := by
      rw [← hm]
      exact hsum
    have h2 := Shares.shares_sum_to_whole l.weight m h1
    rw [← hm] at h2
    exact h2
  refine {
    creation_block_pays_88 := hstart
    nobody_skips_block0 := ?_
    tax_is_under_block0 := ?_
    block0_keeps_at_most_12 := Block0.buyer_keeps_at_most_12
    never_above_block0 := habove
    fee_only_falls := ?_
    ends_at_the_tax := ?_
    stays_at_the_tax := fun p hp =>
      Schedule.stays_after_last_period (plan l).linear (plan l).cliff (plan l).periods (plan l).reduction p hp
    next_block_pays_the_tax := ?_
    shield_lasts_its_minutes := ?_
    fee_never_exceeds_the_trade := ?_
    fee_parts_are_the_fee := Fee.parts_sum
    shares_are_the_whole := hwhole
    every_wallet_has_a_share := hall
    payouts_are_exact := ?_
    sides_are_the_claim := fun claimed =>
      ⟨Shares.sides_are_the_claim claimed l.creatorSide hside, Shares.creator_side_le_claim claimed l.creatorSide hside⟩
    plan_carries_the_shares := ?_
    vault_is_always_solvent := fun actions => Vault.always_solvent l.count l.share hwhole actions
    guard_cap_is_the_share := ?_
    no_wallet_over_the_cap := fun attempts => Guard.no_wallet_over_cap (plan l).guardCap attempts }
  · -- nobody skips Block 0
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      rfl
    | some s =>
      rw [plan_of_some l s hf]
      rfl
  · -- the tax is under 88%
    show l.tax < 8800
    omega
  · -- the fee only falls: by the rule when the schedule is Block 0's, minute by minute when it is a Shield's
    intro p q hpq
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      exact Schedule.only_falls_linear (Block0.bps * 100000) 1 ((Block0.bps - l.tax) * 100000) p q hpq
    | some s =>
      rw [plan_of_some l s hf]
      exact Schedule.only_falls_exponential s.cliff s.periods s.reduction
        (Shield.every_shield_only_falls s (Shield.find_is_on_the_menu l.tax l.shield s hf).1) p q hpq
  · -- the schedule ends at the tax
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      have h1 := Schedule.block0_later_periods l.tax 1 (by omega) (Nat.le_refl 1)
      show l.tax * 100000 ≤ Schedule.feeAt true (8800 * 100000) 1 ((8800 - l.tax) * 100000) 1 ∧
        Schedule.feeAt true (8800 * 100000) 1 ((8800 - l.tax) * 100000) 1 < l.tax * 100000 + 120000
      omega
    | some s =>
      rw [plan_of_some l s hf]
      obtain ⟨hmem, hst, _⟩ := Shield.find_is_on_the_menu l.tax l.shield s hf
      have h1 := Shield.every_shield_ends_at_its_tax s hmem
      rw [hst] at h1
      exact ⟨h1.1, h1.2.1⟩
  · -- without a Shield, the next block pays exactly the tax
    intro h0 p hp
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      exact Schedule.block0_later_periods l.tax p (by omega) hp
    | some s =>
      obtain ⟨hmem, _, hper⟩ := Shield.find_is_on_the_menu l.tax l.shield s hf
      have h1 := Shield.every_shield_has_minutes s hmem
      omega
  · -- a Shield lasts its minutes
    intro h0
    cases hf : Shield.find l.tax l.shield with
    | none =>
      have h1 := every_choice_has_a_shield l.tax htax l.shield (shield_minutes l.shield hshield h0)
      rw [hf] at h1
      cases h1
    | some s =>
      rw [plan_of_some l s hf]
      exact ⟨(Shield.find_is_on_the_menu l.tax l.shield s hf).2.2, rfl, rfl⟩
  · -- the fee never exceeds the trade
    intro amount p
    have h1 := habove p
    exact Fee.ofNumerator_le_amount amount ((plan l).feeAt p) (by omega)
  · -- payouts are exact
    intro amount
    have h1 : sumTo l.share (m + 1) = 10000 := by
      rw [← hm]
      exact hwhole
    have h2 := Shares.payouts_are_the_creator_side amount l.share m h1
    rw [← hm] at h2
    exact h2
  · -- the plan carries the shares
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      rfl
    | some s =>
      rw [plan_of_some l s hf]
      rfl
  · -- the Guard's cap
    have hg : l.guard ≤ 500 := guard_in_range l.guard hguard
    refine ⟨?_, Guard.cap_le_supply supplyRaw l.guard (by omega)⟩
    cases hf : Shield.find l.tax l.shield with
    | none =>
      rw [plan_of_none l hf]
      rfl
    | some s =>
      rw [plan_of_some l s hf]
      rfl

/-- Whatever the schedule, the plan carries the same numbers for the pool. -/
theorem plan_pool (l : Launch) :
    (plan l).creatorFeePct = l.creatorSide / 100 ∧ (plan l).creatorLockedLp = l.creatorSide / 100 ∧
    (plan l).platformLockedLp = 100 - l.creatorSide / 100 ∧ (plan l).graduatedFee = l.tax ∧ (plan l).openCap = l.openCap ∧
    (plan l).gradCap = l.gradCap ∧ (plan l).raiseFee = l.raiseFee ∧ (plan l).supplyRaw = supplyRaw := by
  cases hf : Shield.find l.tax l.shield with
  | none =>
    rw [plan_of_none l hf]
    exact ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
  | some s =>
    rw [plan_of_some l s hf]
    exact ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- Stated, valid and fit for the chain, thus the pool is what was stated. -/
theorem thus_onchain (l : Launch) (h : l.Valid) (c : l.OnChain) : ChainPromises l := by
  have every := thus l h
  obtain ⟨htax, _, _, _, _, _, _, hside, hopen, hgrad, hraise⟩ := h
  obtain ⟨hone, _, hwhole⟩ := c
  obtain ⟨hfee, hclp, hplp, hgf, hoc, hgc, hrf, hsr⟩ := plan_pool l
  have ht : 25 ≤ l.tax ∧ l.tax ≤ 1000 := tax_in_range l.tax htax
  have hr : (plan l).raiseFee ≤ 100 := by
    have h50 : l.raiseFee ≤ 50 := hraise
    omega
  refine {
    creator_side_is_in_the_pool := by omega
    one_wallet_is_paid := ?_
    liquidity_is_locked := by omega
    graduated_fee_is_the_tax := by omega
    graduates_above_open := by omega
    raise_fee_is_capped := fun raised =>
      ⟨Graduation.raise_fee_is_capped raised (plan l).raiseFee hr, Graduation.three_parts_are_the_raise raised (plan l).raiseFee,
        Graduation.locked_is_most_of_the_pool_part raised (plan l).raiseFee⟩
    supply_is_a_billion := ?_ }
  · -- one wallet, and all of the creator's side is its share
    have h1 := every.shares_are_the_whole
    rw [hone] at h1
    have e : sumTo l.share 1 = 0 + l.share 0 := rfl
    exact ⟨hone, by omega⟩
  · rw [hsr]
    rfl

end Thus
