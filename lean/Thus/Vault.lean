/-
THUS · the Vault: a coin's fee share, split on chain by a list nobody can change.

The vault, without the bytes: a list of wallets with their shares in basis points and what each has been paid, what the vault
holds above its own rent (`balance`), and the running total it has paid out. Its arithmetic:

  received     = balance + paidTotal
  entitled(i)  = ⌊received × share(i) / 10000⌋
  owed(i)      = entitled(i) − paid(i)
  Pay(i)       : paid(i) += owed(i) · paidTotal += owed(i) · balance −= owed(i)
  a deposit    : balance += amount            (an ordinary transfer; the vault's program is not even called)

Numbers here are unbounded. A program's are u64 and u128 and it refuses what does not fit: what it computes when it does
not refuse is what is proven here (`entitled_le`: a share never exceeds what was received, so nothing but the running totals
can outgrow a u64, and they are checked).
-/
import Thus.Basic

namespace Thus.Vault

structure Vault where
  /-- How many wallets are on the list. -/
  count : Nat
  /-- The share of wallet `i`, in basis points. -/
  share : Nat → Nat
  /-- What wallet `i` has been paid so far. -/
  paid : Nat → Nat
  /-- What the vault holds above its own rent. -/
  balance : Nat
  /-- Everything it has paid out, as the record keeps it. -/
  paidTotal : Nat

/-- Everything that ever reached the vault. -/
def received (v : Vault) : Nat := v.balance + v.paidTotal

/-- A share of what was received, rounded down. -/
def entitled (r s : Nat) : Nat := r * s / 10000

/-- What wallet `i` is owed now. -/
def owed (v : Vault) (i : Nat) : Nat := entitled (received v) (v.share i) - v.paid i

/-- A vault as `Create` leaves it: the list, nothing received, nothing paid. -/
def fresh (count : Nat) (share : Nat → Nat) : Vault :=
  { count := count, share := share, paid := fun _ => 0, balance := 0, paidTotal := 0 }

/-- Money in. -/
def deposit (v : Vault) (a : Nat) : Vault :=
  { count := v.count, share := v.share, paid := v.paid, balance := v.balance + a, paidTotal := v.paidTotal }

/-- `Pay(i)`: wallet `i` is paid what it is owed. -/
def pay (v : Vault) (i : Nat) : Vault :=
  { count := v.count, share := v.share, paid := fun j => if j = i then v.paid j + owed v i else v.paid j,
    balance := v.balance - owed v i, paidTotal := v.paidTotal + owed v i }

/-- A vault in order: the shares are the whole, the running total is what the wallets were paid, and no wallet was paid more
than its share of what was received. -/
structure Good (v : Vault) : Prop where
  shares : sumTo v.share v.count = 10000
  total : v.paidTotal = sumTo v.paid v.count
  never_overpaid : ∀ i, i < v.count → v.paid i ≤ entitled (received v) (v.share i)

/-- A share of at most the whole is never more than what was received: no payout can outgrow the money that came in. -/
theorem entitled_le (r s : Nat) (h : s ≤ 10000) : entitled r s ≤ r := by
  have h1 : r * s ≤ r * 10000 := Nat.mul_le_mul (Nat.le_refl r) h
  show r * s / 10000 ≤ r
  omega

/-- V4 · A wallet's entitlement is its exact share, rounded down: within one lamport of it. -/
theorem entitled_within_one (r s : Nat) : entitled r s * 10000 ≤ r * s ∧ r * s < (entitled r s + 1) * 10000 := by
  show r * s / 10000 * 10000 ≤ r * s ∧ r * s < (r * s / 10000 + 1) * 10000
  constructor <;> omega

theorem entitled_mono (r r' s : Nat) (h : r ≤ r') : entitled r s ≤ entitled r' s := by
  have h1 : r * s ≤ r' * s := Nat.mul_le_mul h (Nat.le_refl s)
  show r * s / 10000 ≤ r' * s / 10000
  omega

/-- V3 · What all the wallets are owed together is never more than the vault holds above its rent: every payout can be made,
and none ever reaches into the rent. -/
theorem owed_sum_le_balance (v : Vault) (hg : Good v) : sumTo (fun i => owed v i) v.count ≤ v.balance := by
  have hs : sumTo v.share v.count = 10000 := hg.shares
  have ht : v.paidTotal = sumTo v.paid v.count := hg.total
  have h0 : sumTo v.share v.count ≤ 10000 := by omega
  have h1 : sumTo (fun j => received v * v.share j / 10000) v.count ≤ received v :=
    floor_sum_le_whole (received v) 10000 (by omega) v.share v.count h0
  have h2 : sumTo (fun j => received v * v.share j / 10000 - v.paid j) v.count + sumTo v.paid v.count
      = sumTo (fun j => received v * v.share j / 10000) v.count :=
    sumTo_sub (fun j => received v * v.share j / 10000) v.paid v.count hg.never_overpaid
  have hr : received v = v.balance + v.paidTotal := rfl
  show sumTo (fun j => received v * v.share j / 10000 - v.paid j) v.count ≤ v.balance
  omega

/-- V3 · So is what any one wallet is owed. -/
theorem owed_le_balance (v : Vault) (hg : Good v) (i : Nat) (hi : i < v.count) : owed v i ≤ v.balance := by
  have h1 : sumTo (fun j => owed v j) v.count ≤ v.balance := owed_sum_le_balance v hg
  have h2 : owed v i ≤ sumTo (fun j => owed v j) v.count := le_sumTo (fun j => owed v j) v.count i hi
  omega

/-- Paying a wallet does not change what the vault has received. -/
theorem received_pay (v : Vault) (hg : Good v) (i : Nat) (hi : i < v.count) : received (pay v i) = received v := by
  have ho : owed v i ≤ v.balance := owed_le_balance v hg i hi
  show v.balance - owed v i + (v.paidTotal + owed v i) = v.balance + v.paidTotal
  omega

theorem received_deposit (v : Vault) (a : Nat) : received (deposit v a) = received v + a := by
  show v.balance + a + v.paidTotal = v.balance + v.paidTotal + a
  omega

theorem pay_paid_self (v : Vault) (i : Nat) : (pay v i).paid i = v.paid i + owed v i := by
  show (if i = i then v.paid i + owed v i else v.paid i) = v.paid i + owed v i
  rw [ite_eq_left rfl]

theorem pay_paid_other (v : Vault) (i j : Nat) (h : j ≠ i) : (pay v i).paid j = v.paid j := by
  show (if j = i then v.paid j + owed v i else v.paid j) = v.paid j
  rw [ite_eq_right h]

/-- V1 · A vault is in order the moment it is created, whatever list it was given, as long as the shares are the whole. -/
theorem fresh_good (count : Nat) (share : Nat → Nat) (h : sumTo share count = 10000) : Good (fresh count share) :=
  ⟨h, (sumTo_const_zero count).symm, fun _ _ => Nat.zero_le _⟩

theorem deposit_good (v : Vault) (a : Nat) (hg : Good v) : Good (deposit v a) := by
  refine ⟨hg.shares, hg.total, ?_⟩
  intro i hi
  have h1 : v.paid i ≤ entitled (received v) (v.share i) := hg.never_overpaid i hi
  have h2 : entitled (received v) (v.share i) ≤ entitled (received v + a) (v.share i) :=
    entitled_mono (received v) (received v + a) (v.share i) (by omega)
  have h3 : received (deposit v a) = received v + a := received_deposit v a
  have h4 : entitled (received (deposit v a)) (v.share i) = entitled (received v + a) (v.share i) := by rw [h3]
  show v.paid i ≤ entitled (received (deposit v a)) (v.share i)
  omega

theorem pay_good (v : Vault) (hg : Good v) (i : Nat) (hi : i < v.count) : Good (pay v i) := by
  have hr : received (pay v i) = received v := received_pay v hg i hi
  refine ⟨hg.shares, ?_, ?_⟩
  · have h1 : sumTo (fun j => if j = i then v.paid j + owed v i else v.paid j) v.count = sumTo v.paid v.count + owed v i :=
      sumTo_update v.paid i (owed v i) v.count hi
    have h2 : v.paidTotal = sumTo v.paid v.count := hg.total
    show v.paidTotal + owed v i = sumTo (fun j => if j = i then v.paid j + owed v i else v.paid j) v.count
    omega
  · intro j hj
    have hj' : v.paid j ≤ entitled (received v) (v.share j) := hg.never_overpaid j hj
    have h4 : entitled (received (pay v i)) (v.share j) = entitled (received v) (v.share j) := by rw [hr]
    by_cases hji : j = i
    · have h5 : (pay v i).paid j = v.paid j + owed v j := by
        subst hji
        exact pay_paid_self v _
      have h6 : owed v j = entitled (received v) (v.share j) - v.paid j := rfl
      show (pay v i).paid j ≤ entitled (received (pay v i)) (v.share j)
      omega
    · have h5 : (pay v i).paid j = v.paid j := pay_paid_other v i j hji
      show (pay v i).paid j ≤ entitled (received (pay v i)) (v.share j)
      omega

/-- V4 · The moment a wallet is paid, its total is exactly its share of everything received, rounded down. -/
theorem paid_in_full (v : Vault) (hg : Good v) (i : Nat) (hi : i < v.count) :
    (pay v i).paid i = entitled (received v) (v.share i) := by
  have h1 : v.paid i ≤ entitled (received v) (v.share i) := hg.never_overpaid i hi
  have h2 : (pay v i).paid i = v.paid i + owed v i := pay_paid_self v i
  have h3 : owed v i = entitled (received v) (v.share i) - v.paid i := rfl
  omega

/-- V5 · Paying one wallet takes nothing from what another is owed. -/
theorem others_untouched (v : Vault) (hg : Good v) (i j : Nat) (hi : i < v.count) (hji : j ≠ i) :
    owed (pay v i) j = owed v j := by
  have hr : received (pay v i) = received v := received_pay v hg i hi
  have h4 : entitled (received (pay v i)) (v.share j) = entitled (received v) (v.share j) := by rw [hr]
  have h5 : (pay v i).paid j = v.paid j := pay_paid_other v i j hji
  have h6 : owed v j = entitled (received v) (v.share j) - v.paid j := rfl
  show entitled (received (pay v i)) (v.share j) - (pay v i).paid j = owed v j
  omega

/-- V6 · The order of the payouts does not matter: each of two wallets ends with the same total whichever is paid first. -/
theorem order_does_not_matter (v : Vault) (hg : Good v) (i j : Nat) (hi : i < v.count) (hij : i ≠ j) :
    (pay (pay v i) j).paid j = (pay v j).paid j ∧ (pay (pay v i) j).paid i = (pay v i).paid i := by
  have hji : j ≠ i := Ne.symm hij
  have h1 : owed (pay v i) j = owed v j := others_untouched v hg i j hi hji
  have h2 : (pay (pay v i) j).paid j = (pay v i).paid j + owed (pay v i) j := pay_paid_self (pay v i) j
  have h3 : (pay v i).paid j = v.paid j := pay_paid_other v i j hji
  have h4 : (pay v j).paid j = v.paid j + owed v j := pay_paid_self v j
  have h5 : (pay (pay v i) j).paid i = (pay v i).paid i := pay_paid_other (pay v i) j i hij
  constructor <;> omega

/-- V7 · When every wallet is paid up, what is left in the vault is fewer lamports than there are wallets: the fractions,
which are paid as more comes in. -/
theorem dust_under_count (v : Vault) (hg : Good v) (hn : 0 < v.count) (hall : ∀ i, i < v.count → owed v i = 0) :
    v.balance < v.count := by
  have hs : sumTo v.share v.count = 10000 := hg.shares
  have ht : v.paidTotal = sumTo v.paid v.count := hg.total
  have e : sumTo v.paid v.count = sumTo (fun j => received v * v.share j / 10000) v.count :=
    sumTo_congr v.paid (fun j => received v * v.share j / 10000) v.count (fun j hj => by
      have h1 : v.paid j ≤ received v * v.share j / 10000 := hg.never_overpaid j hj
      have h2 : received v * v.share j / 10000 - v.paid j = 0 := hall j hj
      show v.paid j = received v * v.share j / 10000
      omega)
  have hgt : received v * sumTo v.share v.count + v.count
      ≤ 10000 * (sumTo (fun j => received v * v.share j / 10000) v.count + v.count) :=
    floor_sum_gt (received v) 10000 (by omega) v.share v.count
  rw [hs] at hgt
  have hr : received v = v.balance + v.paidTotal := rfl
  omega

/-- V8 · A wallet that was just paid is owed nothing: paying twice pays once. -/
theorem paid_twice_pays_nothing (v : Vault) (hg : Good v) (i : Nat) (hi : i < v.count) : owed (pay v i) i = 0 := by
  have hr : received (pay v i) = received v := received_pay v hg i hi
  have h1 : (pay v i).paid i = entitled (received v) (v.share i) := paid_in_full v hg i hi
  have h2 : entitled (received (pay v i)) (v.share i) = entitled (received v) (v.share i) := by rw [hr]
  show entitled (received (pay v i)) (v.share i) - (pay v i).paid i = 0
  omega

/-- V8 · Money coming in never lowers what a wallet is owed. -/
theorem deposit_never_lowers (v : Vault) (a i : Nat) : owed v i ≤ owed (deposit v a) i := by
  have h3 : received (deposit v a) = received v + a := received_deposit v a
  have h2 : entitled (received v) (v.share i) ≤ entitled (received v + a) (v.share i) :=
    entitled_mono (received v) (received v + a) (v.share i) (by omega)
  have h4 : entitled (received (deposit v a)) (v.share i) = entitled (received v + a) (v.share i) := by rw [h3]
  show entitled (received v) (v.share i) - v.paid i ≤ entitled (received (deposit v a)) (v.share i) - v.paid i
  omega

/-- Everything that can happen to a vault: money comes in, or someone sends `Pay` for an index. -/
inductive Action where
  | deposit (amount : Nat)
  | pay (index : Nat)

/-- One action. `Pay` for an index that is not on the list is refused by the program, and nothing changes. -/
def act (v : Vault) : Action → Vault
  | Action.deposit amount => deposit v amount
  | Action.pay index => if index < v.count then pay v index else v

def run (v : Vault) : List Action → Vault
  | [] => v
  | a :: rest => run (act v a) rest

theorem act_good (v : Vault) (a : Action) (hg : Good v) : Good (act v a) := by
  cases a with
  | deposit amount => exact deposit_good v amount hg
  | pay index =>
    by_cases h : index < v.count
    · have e : act v (Action.pay index) = pay v index := by
        show (if index < v.count then pay v index else v) = pay v index
        rw [ite_eq_left h]
      rw [e]
      exact pay_good v hg index h
    · have e : act v (Action.pay index) = v := by
        show (if index < v.count then pay v index else v) = v
        rw [ite_eq_right h]
      rw [e]
      exact hg

theorem run_good (actions : List Action) : ∀ v : Vault, Good v → Good (run v actions) := by
  induction actions with
  | nil =>
    intro v hg
    exact hg
  | cons a rest ih =>
    intro v hg
    exact ih (act v a) (act_good v a hg)

/-- V2 · Whatever comes in and whoever sends `Pay`, in whatever order and however many times, the vault stays in order. -/
theorem always_in_order (count : Nat) (share : Nat → Nat) (h : sumTo share count = 10000) (actions : List Action) :
    Good (run (fresh count share) actions) :=
  run_good actions (fresh count share) (fresh_good count share h)

/-- V3 · So at every moment of a vault's life, what its wallets are owed is covered by what it holds. -/
theorem always_solvent (count : Nat) (share : Nat → Nat) (h : sumTo share count = 10000) (actions : List Action) :
    sumTo (fun i => owed (run (fresh count share) actions) i) (run (fresh count share) actions).count
      ≤ (run (fresh count share) actions).balance :=
  owed_sum_le_balance (run (fresh count share) actions) (always_in_order count share h actions)

end Thus.Vault
