/-
THUS · the arithmetic every module's proof stands on.

No Mathlib: Lean's core library and `omega`. A list of wallets is modelled as a count `n` and functions of the index
(`share i`, `paid i`), and a total over the list as `sumTo f n = f 0 + … + f (n-1)`.

`lastTakesRest` is the one rule a whole is divided by everywhere in THUS: every entry but the last gets its share rounded
down, and the last takes what the rounding left, so nothing is lost and nothing is made.
-/
namespace Thus

/-- `f 0 + … + f (n-1)`. -/
def sumTo (f : Nat → Nat) : Nat → Nat
  | 0 => 0
  | n + 1 => sumTo f n + f n

@[simp] theorem sumTo_zero (f : Nat → Nat) : sumTo f 0 = 0 := rfl

@[simp] theorem sumTo_succ (f : Nat → Nat) (n : Nat) : sumTo f (n + 1) = sumTo f n + f n := rfl

/-- One more entry never lowers a total. -/
theorem sumTo_le_succ (f : Nat → Nat) (n : Nat) : sumTo f n ≤ sumTo f (n + 1) := by
  show sumTo f n ≤ sumTo f n + f n
  omega

/-- A list of nothing adds up to nothing. -/
theorem sumTo_const_zero (n : Nat) : sumTo (fun _ => 0) n = 0 := by
  induction n with
  | zero => rfl
  | succ n ih =>
    show sumTo (fun _ => 0) n + 0 = 0
    omega

/-- Two lists that agree at every index have the same total. -/
theorem sumTo_congr (f g : Nat → Nat) (n : Nat) (h : ∀ j, j < n → f j = g j) : sumTo f n = sumTo g n := by
  induction n with
  | zero => first | rfl | simp
  | succ n ih =>
    have h1 : sumTo f n = sumTo g n := ih (fun j hj => h j (by omega))
    have h2 : f n = g n := h n (by omega)
    show sumTo f n + f n = sumTo g n + g n
    omega

/-- No entry is larger than the total. -/
theorem le_sumTo (f : Nat → Nat) (n i : Nat) (hi : i < n) : f i ≤ sumTo f n := by
  induction n with
  | zero => omega
  | succ n ih =>
    show f i ≤ sumTo f n + f n
    by_cases h : i = n
    · rw [h]
      omega
    · have h1 : f i ≤ sumTo f n := ih (by omega)
      omega

/-- Entry by entry, `g` is under `f`: the total of the differences is the difference of the totals. -/
theorem sumTo_sub (f g : Nat → Nat) (n : Nat) (h : ∀ j, j < n → g j ≤ f j) :
    sumTo (fun j => f j - g j) n + sumTo g n = sumTo f n := by
  induction n with
  | zero => first | rfl | simp
  | succ n ih =>
    have h1 : sumTo (fun j => f j - g j) n + sumTo g n = sumTo f n := ih (fun j hj => h j (by omega))
    have h2 : g n ≤ f n := h n (by omega)
    show sumTo (fun j => f j - g j) n + (f n - g n) + (sumTo g n + g n) = sumTo f n + f n
    omega

/-- Adding `a` to the entry at `i` adds `a` to the total. -/
theorem sumTo_update (f : Nat → Nat) (i a n : Nat) (hi : i < n) :
    sumTo (fun j => if j = i then f j + a else f j) n = sumTo f n + a := by
  induction n with
  | zero => omega
  | succ n ih =>
    show sumTo (fun j => if j = i then f j + a else f j) n + (if n = i then f n + a else f n) = sumTo f n + f n + a
    by_cases h : n = i
    · have h0 : sumTo (fun j => if j = i then f j + a else f j) n = sumTo f n :=
        sumTo_congr (fun j => if j = i then f j + a else f j) f n (fun j hj => ite_eq_right (by omega))
      rw [ite_eq_left h, h0]
      omega
    · have h1 : sumTo (fun j => if j = i then f j + a else f j) n = sumTo f n + a := ih (by omega)
      rw [ite_eq_right h, h1]
      omega

/-- A positive factor cancels from both sides of `≤`. -/
theorem le_of_mul_le_mul (d a b : Nat) (hd : 0 < d) (h : d * a ≤ d * b) : a ≤ b := by
  by_cases hab : a ≤ b
  · exact hab
  · have h1 : b + 1 ≤ a := by omega
    have h2 : d * (b + 1) ≤ d * a := Nat.mul_le_mul (Nat.le_refl d) h1
    simp only [Nat.mul_add, Nat.mul_one] at h2
    omega

/-- Rounding each share down never hands out more than there is: `d · Σ ⌊t·sᵢ/d⌋ ≤ t · Σ sᵢ`. -/
theorem floor_sum_le (t d : Nat) (s : Nat → Nat) (n : Nat) :
    d * sumTo (fun j => t * s j / d) n ≤ t * sumTo s n := by
  induction n with
  | zero =>
    show d * 0 ≤ t * 0
    omega
  | succ n ih =>
    have h1 : d * (t * s n / d) + t * s n % d = t * s n := Nat.div_add_mod (t * s n) d
    show d * (sumTo (fun j => t * s j / d) n + t * s n / d) ≤ t * (sumTo s n + s n)
    simp only [Nat.mul_add]
    omega

/-- And never falls a whole unit short on any share: `t · Σ sᵢ + n ≤ d · (Σ ⌊t·sᵢ/d⌋ + n)`. -/
theorem floor_sum_gt (t d : Nat) (hd : 0 < d) (s : Nat → Nat) (n : Nat) :
    t * sumTo s n + n ≤ d * (sumTo (fun j => t * s j / d) n + n) := by
  induction n with
  | zero =>
    show t * 0 + 0 ≤ d * (0 + 0)
    omega
  | succ n ih =>
    have h1 : d * (t * s n / d) + t * s n % d = t * s n := Nat.div_add_mod (t * s n) d
    have h2 : t * s n % d < d := Nat.mod_lt (t * s n) hd
    have h3 : t * sumTo s n + n ≤ d * (sumTo (fun j => t * s j / d) n + n) := ih
    simp only [Nat.mul_add] at h3
    show t * (sumTo s n + s n) + (n + 1) ≤ d * (sumTo (fun j => t * s j / d) n + t * s n / d + (n + 1))
    simp only [Nat.mul_add, Nat.mul_one]
    omega

/-- Shares that are no more than the whole, each rounded down, never hand out more than the amount: `Σ ⌊t·sᵢ/d⌋ ≤ t`. -/
theorem floor_sum_le_whole (t d : Nat) (hd : 0 < d) (s : Nat → Nat) (n : Nat) (hs : sumTo s n ≤ d) :
    sumTo (fun j => t * s j / d) n ≤ t := by
  have h1 : d * sumTo (fun j => t * s j / d) n ≤ t * sumTo s n := floor_sum_le t d s n
  have h2 : t * sumTo s n ≤ t * d := Nat.mul_le_mul (Nat.le_refl t) hs
  have h3 : t * d = d * t := Nat.mul_comm t d
  exact le_of_mul_le_mul d (sumTo (fun j => t * s j / d) n) t hd (by omega)

/-- Divide `t` by weights `s` over a whole of `d`: every entry but the last gets `⌊t·sᵢ/d⌋`, and the last of the `n` gets what
is left of `t`. The one rule weights become shares by, and a claim becomes payouts. -/
def lastTakesRest (t d : Nat) (s : Nat → Nat) (n i : Nat) : Nat :=
  if i + 1 = n then t - sumTo (fun j => t * s j / d) i else t * s i / d

theorem lastTakesRest_front (t d : Nat) (s : Nat → Nat) (n i : Nat) (h : i + 1 < n) :
    lastTakesRest t d s n i = t * s i / d := by
  have hne : ¬ (i + 1 = n) := by omega
  show (if i + 1 = n then t - sumTo (fun j => t * s j / d) i else t * s i / d) = t * s i / d
  rw [ite_eq_right hne]

theorem lastTakesRest_last (t d : Nat) (s : Nat → Nat) (m : Nat) :
    lastTakesRest t d s (m + 1) m = t - sumTo (fun j => t * s j / d) m := by
  show (if m + 1 = m + 1 then t - sumTo (fun j => t * s j / d) m else t * s m / d) = t - sumTo (fun j => t * s j / d) m
  rw [ite_eq_left rfl]

/-- Nothing is lost and nothing is made: the entries add up to exactly `t`. -/
theorem lastTakesRest_sum (t d : Nat) (hd : 0 < d) (s : Nat → Nat) (m : Nat) (hs : sumTo s m ≤ d) :
    sumTo (lastTakesRest t d s (m + 1)) (m + 1) = t := by
  have hfront : sumTo (lastTakesRest t d s (m + 1)) m = sumTo (fun j => t * s j / d) m :=
    sumTo_congr (lastTakesRest t d s (m + 1)) (fun j => t * s j / d) m
      (fun j hj => lastTakesRest_front t d s (m + 1) j (by omega))
  have hlast : lastTakesRest t d s (m + 1) m = t - sumTo (fun j => t * s j / d) m := lastTakesRest_last t d s m
  have hle : sumTo (fun j => t * s j / d) m ≤ t := floor_sum_le_whole t d hd s m hs
  show sumTo (lastTakesRest t d s (m + 1)) m + lastTakesRest t d s (m + 1) m = t
  omega

/-- The last entry gets at least its own share, rounded down. -/
theorem lastTakesRest_last_ge (t d : Nat) (hd : 0 < d) (s : Nat → Nat) (m : Nat) (hs : sumTo s (m + 1) ≤ d) :
    t * s m / d ≤ lastTakesRest t d s (m + 1) m := by
  have hlast : lastTakesRest t d s (m + 1) m = t - sumTo (fun j => t * s j / d) m := lastTakesRest_last t d s m
  have hall : sumTo (fun j => t * s j / d) m + t * s m / d ≤ t := floor_sum_le_whole t d hd s (m + 1) hs
  omega

/-- And what the rounding left it is less than one unit an entry. -/
theorem lastTakesRest_last_lt (t d : Nat) (hd : 0 < d) (s : Nat → Nat) (m : Nat) (hs : sumTo s (m + 1) = d) :
    lastTakesRest t d s (m + 1) m < t * s m / d + (m + 1) := by
  have hlast : lastTakesRest t d s (m + 1) m = t - sumTo (fun j => t * s j / d) m := lastTakesRest_last t d s m
  have hgt : t * sumTo s (m + 1) + (m + 1) ≤ d * (sumTo (fun j => t * s j / d) m + t * s m / d + (m + 1)) :=
    floor_sum_gt t d hd s (m + 1)
  rw [hs] at hgt
  have hq : 0 ≤ t * s m / d := Nat.zero_le _
  by_cases hc : sumTo (fun j => t * s j / d) m + t * s m / d + (m + 1) ≤ t
  · have h3 : d * (sumTo (fun j => t * s j / d) m + t * s m / d + (m + 1)) ≤ d * t := Nat.mul_le_mul (Nat.le_refl d) hc
    have h4 : t * d = d * t := Nat.mul_comm t d
    omega
  · omega

/-- The `i`-th entry of a list, 0 past its end: how a launch writes its list of weights down. -/
def nth : List Nat → Nat → Nat
  | [], _ => 0
  | x :: _, 0 => x
  | _ :: rest, i + 1 => nth rest i

end Thus
