import ThusFarmWalletPolicy

/-! Accounting projection of Farm V2 active wallet records. Elapsed time is
already clamped to campaign duration. Owner/PDA authentication, position
selection, nonce, request deadline and byte-to-Nat correspondence remain
separate boundary obligations. No token execution or wall-clock theorem. -/
namespace ThusFarmV2Ledger

structure Entry where
  amount : Nat
  opened : Nat
  claimed : Nat
  deriving Repr, DecidableEq

def scaled (t : Nat) (p : Entry) : Nat := p.amount * (t - p.opened)
def earned (den t : Nat) (p : Entry) : Nat := scaled t p / den
def reserve (den duration : Nat) (p : Entry) : Nat := earned den duration p - p.claimed
def pending (den t : Nat) (p : Entry) : Nat := scaled t p - p.claimed * den
def withClaim (p : Entry) (claimed : Nat) : Entry := ⟨p.amount, p.opened, claimed⟩
def due (den t : Nat) (p : Entry) : Nat := earned den t p - p.claimed

def totalOf (w : Entry → Nat) : List Entry → Nat
  | [] => 0
  | p :: ps => w p + totalOf w ps

def Good (den t : Nat) (xs : List Entry) : Prop :=
  ∀ p ∈ xs, p.opened ≤ t ∧ p.claimed ≤ earned den t p

theorem total_append (w : Entry → Nat) (xs ys : List Entry) :
    totalOf w (xs ++ ys) = totalOf w xs + totalOf w ys := by
  induction xs with
  | nil => simp [totalOf]
  | cons p ps ih => simp [totalOf, ih, Nat.add_assoc]

theorem total_split (w : Entry → Nat) (xs ys : List Entry) (p : Entry) :
    totalOf w (xs ++ p :: ys) = w p + totalOf w (xs ++ ys) := by
  simp only [total_append, totalOf]
  omega

theorem earned_mono (den : Nat) (p : Entry) {t u : Nat} (h : t ≤ u) :
    earned den t p ≤ earned den u p := by
  unfold earned scaled
  apply Nat.div_le_div_right
  exact Nat.mul_le_mul_left _ (Nat.sub_le_sub_right h _)

theorem claimed_scaled_le (den t : Nat) (p : Entry)
    (h : p.claimed ≤ earned den t p) : p.claimed * den ≤ scaled t p := by
  have hm := Nat.mul_le_mul_right den h
  have hd : earned den t p * den ≤ scaled t p := Nat.div_mul_le_self _ _
  exact Nat.le_trans hm hd

theorem pending_advance_one (den t dt : Nat) (p : Entry)
    (ho : p.opened ≤ t) (hc : p.claimed ≤ earned den t p) :
    pending den (t + dt) p = pending den t p + p.amount * dt := by
  have h := claimed_scaled_le den t p hc
  have he : t + dt - p.opened = (t - p.opened) + dt := by omega
  unfold scaled at h
  unfold pending scaled
  rw [he, Nat.mul_add]
  omega

theorem pending_advance_all (den t dt : Nat) (xs : List Entry)
    (h : Good den t xs) :
    totalOf (pending den (t + dt)) xs =
      totalOf (pending den t) xs + totalOf Entry.amount xs * dt := by
  induction xs with
  | nil => simp [totalOf]
  | cons p ps ih =>
    have hp := h p (by simp)
    have ht : Good den t ps := by
      intro q hq
      exact h q (by simp [hq])
    simp only [totalOf, Nat.add_mul]
    rw [pending_advance_one den t dt p hp.1 hp.2, ih ht]
    omega

theorem claim_pending_exact (den t : Nat) (p : Entry)
    (hc : p.claimed ≤ earned den t p) :
    pending den t p =
      due den t p * den + pending den t (withClaim p (earned den t p)) := by
  have h₁ := claimed_scaled_le den t p hc
  have h₂ : earned den t p * den ≤ scaled t p := Nat.div_mul_le_self _ _
  have he : p.claimed + due den t p = earned den t p := by
    unfold due
    omega
  have hm := congrArg (fun n : Nat => n * den) he
  change (p.claimed + due den t p) * den = earned den t p * den at hm
  rw [Nat.add_mul] at hm
  change scaled t p - p.claimed * den =
    due den t p * den + (scaled t p - earned den t p * den)
  omega

theorem claim_reserve_exact (den t duration : Nat) (p : Entry)
    (hc : p.claimed ≤ earned den t p) (ht : t ≤ duration) :
    reserve den duration p =
      due den t p + reserve den duration (withClaim p (earned den t p)) := by
  have hb := earned_mono den p ht
  change earned den duration p - p.claimed =
    (earned den t p - p.claimed) + (earned den duration p - earned den t p)
  omega

structure Ledger where
  elapsed : Nat
  principal : Nat
  free : Nat
  reserved : Nat
  paid : Nat
  exposure : Nat
  book : List Entry
  deriving Repr

def initial (budget : Nat) : Ledger := ⟨0, 0, budget, 0, 0, 0, []⟩

def meter (den : Nat) (s : Ledger) : ThusFarmBudget.Meter :=
  ⟨s.elapsed, s.principal, s.exposure, s.paid * den, totalOf (pending den s.elapsed) s.book⟩

def Valid (cap duration budget den : Nat) (s : Ledger) : Prop :=
  s.elapsed ≤ duration ∧ Good den s.elapsed s.book ∧
  s.principal = totalOf Entry.amount s.book ∧
  s.reserved = totalOf (reserve den duration) s.book ∧
  s.free + s.reserved + s.paid = budget ∧
  ThusFarmBudget.Reachable cap 1 (meter den s)

theorem initial_valid (cap duration budget den : Nat) :
    Valid cap duration budget den (initial budget) := by
  refine ⟨Nat.zero_le _, ?_, rfl, rfl, ?_, ?_⟩
  · intro p hp
    simp [initial] at hp
  · simp [initial]
  · have h : meter den (initial budget) = ThusFarmBudget.initial := by
      simp [meter, initial, ThusFarmBudget.initial, totalOf]
    rw [h]
    exact ThusFarmBudget.Reachable.initial

def advance (s : Ledger) (dt : Nat) : Ledger :=
  ⟨s.elapsed + dt, s.principal, s.free, s.reserved, s.paid,
    s.exposure + s.principal * dt, s.book⟩

theorem advance_preserves {cap duration budget den : Nat} {s : Ledger}
    (h : Valid cap duration budget den s) (dt : Nat)
    (ht : s.elapsed + dt ≤ duration) :
    Valid cap duration budget den (advance s dt) := by
  rcases h with ⟨_, hg, hp, hr, hb, hm⟩
  refine ⟨ht, ?_, hp, hr, hb, ?_⟩
  · intro p hmem
    change p ∈ s.book at hmem
    change p.opened ≤ s.elapsed + dt ∧ p.claimed ≤ earned den (s.elapsed + dt) p
    have old := hg p hmem
    exact ⟨by omega, Nat.le_trans old.2 (earned_mono den p (by omega))⟩
  · have he := pending_advance_all den s.elapsed dt s.book hg
    have eq : meter den (advance s dt) = ThusFarmBudget.advance 1 (meter den s) dt := by
      simp only [meter, advance, ThusFarmBudget.advance, Nat.mul_one]
      rw [he, ← hp]
    rw [eq]
    exact ThusFarmBudget.Reachable.advance hm dt

def newEntry (s : Ledger) (amount : Nat) : Entry := ⟨amount, s.elapsed, 0⟩

def deposited (den duration : Nat) (s : Ledger) (amount : Nat) : Ledger :=
  let p := newEntry s amount
  let r := reserve den duration p
  ⟨s.elapsed, s.principal + amount, s.free - r, s.reserved + r,
    s.paid, s.exposure, p :: s.book⟩

theorem deposit_preserves {cap duration budget den : Nat} {s : Ledger}
    (h : Valid cap duration budget den s) (amount : Nat)
    (hc : s.principal + amount ≤ cap)
    (hf : reserve den duration (newEntry s amount) ≤ s.free) :
    Valid cap duration budget den (deposited den duration s amount) := by
  rcases h with ⟨ht, hg, hp, hr, hb, hm⟩
  refine ⟨ht, ?_, ?_, ?_, ?_, ?_⟩
  · intro p hmem
    change p ∈ newEntry s amount :: s.book at hmem
    rcases List.mem_cons.mp hmem with he | he
    · subst p
      change s.elapsed ≤ s.elapsed ∧ 0 ≤ earned den s.elapsed (newEntry s amount)
      exact ⟨Nat.le_refl _, Nat.zero_le _⟩
    · exact hg p he
  · change s.principal + amount = amount + totalOf Entry.amount s.book
    omega
  · change s.reserved + reserve den duration (newEntry s amount) =
      reserve den duration (newEntry s amount) + totalOf (reserve den duration) s.book
    omega
  · change s.free - reserve den duration (newEntry s amount) +
      (s.reserved + reserve den duration (newEntry s amount)) + s.paid = budget
    omega
  · have eq : meter den (deposited den duration s amount) =
        ThusFarmBudget.deposit (meter den s) amount := by
      simp [meter, deposited, newEntry, pending, scaled, totalOf, ThusFarmBudget.deposit]
    rw [eq]
    exact ThusFarmBudget.Reachable.deposit hm amount hc

-- A selected active record is split out of the list. The runtime must
-- establish this split using the authenticated owner-specific PDA.
def claimedBook (den : Nat) (s : Ledger) (xs ys : List Entry) (p : Entry) : List Entry :=
  xs ++ withClaim p (earned den s.elapsed p) :: ys

def claimedState (den : Nat) (s : Ledger) (xs ys : List Entry) (p : Entry) : Ledger :=
  let d := due den s.elapsed p
  ⟨s.elapsed, s.principal, s.free, s.reserved - d, s.paid + d,
    s.exposure, claimedBook den s xs ys p⟩

theorem claim_preserves {cap duration budget den : Nat} {s : Ledger}
    (h : Valid cap duration budget den s) (xs ys : List Entry) (p : Entry)
    (hs : s.book = xs ++ p :: ys) :
    Valid cap duration budget den (claimedState den s xs ys p) := by
  rcases h with ⟨ht, hg, hp, hr, hb, hm⟩
  have hmem : p ∈ s.book := by simp [hs]
  have hv := hg p hmem
  have hres := claim_reserve_exact den s.elapsed duration p hv.2 ht
  have hpend := claim_pending_exact den s.elapsed p hv.2
  have hrs : s.reserved = reserve den duration p + totalOf (reserve den duration) (xs ++ ys) := by
    rw [hr, hs, total_split]
  have hps : s.principal = p.amount + totalOf Entry.amount (xs ++ ys) := by
    rw [hp, hs, total_split]
  have hms : totalOf (pending den s.elapsed) s.book =
      pending den s.elapsed p + totalOf (pending den s.elapsed) (xs ++ ys) := by
    rw [hs, total_split]
  refine ⟨ht, ?_, ?_, ?_, ?_, ?_⟩
  · intro q hq
    change q ∈ xs ++ withClaim p (earned den s.elapsed p) :: ys at hq
    rcases List.mem_append.mp hq with hl | hl
    · exact hg q (by rw [hs]; exact List.mem_append.mpr (Or.inl hl))
    · rcases List.mem_cons.mp hl with he | he
      · subst q
        exact ⟨hv.1, Nat.le_refl _⟩
      · exact hg q (by rw [hs]; exact List.mem_append.mpr (Or.inr (List.mem_cons.mpr (Or.inr he))))
  · change s.principal = totalOf Entry.amount (xs ++ withClaim p (earned den s.elapsed p) :: ys)
    rw [total_split]
    exact hps
  · change s.reserved - due den s.elapsed p =
      totalOf (reserve den duration) (xs ++ withClaim p (earned den s.elapsed p) :: ys)
    rw [total_split]
    omega
  · change s.free + (s.reserved - due den s.elapsed p) + (s.paid + due den s.elapsed p) = budget
    omega
  · have eq : meter den (claimedState den s xs ys p) =
        ThusFarmBudget.settle (meter den s) 0 (due den s.elapsed p * den) (due den s.elapsed p * den) := by
      have hsum : totalOf (pending den s.elapsed) (claimedBook den s xs ys p) =
          totalOf (pending den s.elapsed) s.book - due den s.elapsed p * den := by
        unfold claimedBook
        rw [total_split]
        omega
      simp only [meter, claimedState, ThusFarmBudget.settle, Nat.sub_zero, Nat.add_mul, hsum]
    rw [eq]
    apply ThusFarmBudget.Reachable.settle hm 0 (due den s.elapsed p * den) (due den s.elapsed p * den)
    · exact Nat.zero_le _
    · change due den s.elapsed p * den ≤ totalOf (pending den s.elapsed) s.book
      omega
    · exact Nat.le_refl _

def exited (den duration : Nat) (s : Ledger) (xs ys : List Entry) (p : Entry) : Ledger :=
  let d := due den s.elapsed p
  let unused := earned den duration p - earned den s.elapsed p
  ⟨s.elapsed, s.principal - p.amount, s.free + unused,
    (s.reserved - d) - unused, s.paid + d, s.exposure, xs ++ ys⟩

theorem exit_preserves {cap duration budget den : Nat} {s : Ledger}
    (h : Valid cap duration budget den s) (xs ys : List Entry) (p : Entry)
    (hs : s.book = xs ++ p :: ys) :
    Valid cap duration budget den (exited den duration s xs ys p) := by
  rcases h with ⟨ht, hg, hp, hr, hb, hm⟩
  have hmem : p ∈ s.book := by simp [hs]
  have hv := hg p hmem
  have hres := claim_reserve_exact den s.elapsed duration p hv.2 ht
  have hpend := claim_pending_exact den s.elapsed p hv.2
  have hunused : reserve den duration (withClaim p (earned den s.elapsed p)) =
      earned den duration p - earned den s.elapsed p := rfl
  rw [hunused] at hres
  have hrs : s.reserved = reserve den duration p + totalOf (reserve den duration) (xs ++ ys) := by
    rw [hr, hs, total_split]
  have hps : s.principal = p.amount + totalOf Entry.amount (xs ++ ys) := by
    rw [hp, hs, total_split]
  have hms : totalOf (pending den s.elapsed) s.book =
      pending den s.elapsed p + totalOf (pending den s.elapsed) (xs ++ ys) := by
    rw [hs, total_split]
  refine ⟨ht, ?_, ?_, ?_, ?_, ?_⟩
  · intro q hq
    change q ∈ xs ++ ys at hq
    rcases List.mem_append.mp hq with hl | hl
    · exact hg q (by rw [hs]; exact List.mem_append.mpr (Or.inl hl))
    · exact hg q (by rw [hs]; exact List.mem_append.mpr (Or.inr (List.mem_cons.mpr (Or.inr hl))))
  · change s.principal - p.amount = totalOf Entry.amount (xs ++ ys)
    omega
  · change (s.reserved - due den s.elapsed p) -
      (earned den duration p - earned den s.elapsed p) = totalOf (reserve den duration) (xs ++ ys)
    omega
  · change (s.free + (earned den duration p - earned den s.elapsed p)) +
      ((s.reserved - due den s.elapsed p) - (earned den duration p - earned den s.elapsed p)) +
      (s.paid + due den s.elapsed p) = budget
    omega
  · have eq : meter den (exited den duration s xs ys p) =
        ThusFarmBudget.settle (meter den s) p.amount (pending den s.elapsed p) (due den s.elapsed p * den) := by
      have hsum : totalOf (pending den s.elapsed) (xs ++ ys) =
          totalOf (pending den s.elapsed) s.book - pending den s.elapsed p := by omega
      simp only [meter, exited, ThusFarmBudget.settle, Nat.add_mul, hsum]
    rw [eq]
    apply ThusFarmBudget.Reachable.settle hm p.amount (pending den s.elapsed p) (due den s.elapsed p * den)
    · change p.amount ≤ s.principal
      omega
    · change pending den s.elapsed p ≤ totalOf (pending den s.elapsed) s.book
      omega
    · omega

-- Requesting a withdrawal changes only the omitted request timestamp.
-- The accounting projection is unchanged after the shared time advance.
theorem projected_payout_envelope {cap duration budget den : Nat} {s : Ledger}
    (h : Valid cap duration budget den s) :
    s.paid * den ≤ cap * s.elapsed := by
  have hb := ThusFarmBudget.payout_envelope h.2.2.2.2.2
  simpa [meter] using hb

theorem fixed_campaign_margin {s : Ledger}
    (h : Valid 164000000000000 31536000 60000000000000 86400000 s) :
    s.paid ≤ 59860000000000 ∧ 140000000000 ≤ s.free + s.reserved := by
  have ht := h.1
  have he := projected_payout_envelope h
  have hc : s.paid * 86400000 ≤ 59860000000000 * 86400000 := by
    omega
  have hp : s.paid ≤ 59860000000000 := by omega
  exact ⟨hp, by have hb := h.2.2.2.2.1; omega⟩

end ThusFarmV2Ledger
