import Svm.Spec.Sbpf.Memory

/-! Paged byte buffers for kernel reduction.

The reference model stores every VM region as a `ByteArray`, which the Lean
kernel reduces as a linked list: a read at offset `k` walks `k` cells and a
bulk copy is quadratic. A `PBuf` is a binary tree over the byte range whose
leaves are little-endian `Nat` pages, so a read or write costs one descent
and a few GMP-accelerated `Nat` operations, and an untouched all-zero range
is a single `zero` node.

`toBytes` is the logical projection onto the reference representation. Every
operation below is proved equal to the corresponding reference `ByteArray`
operation on that projection, for all inputs including out-of-range ones.
Nothing here is specific to Stake, and no axiom is added. -/
namespace ThusFast
open Svm

inductive PTree where
  | zero
  | page (bits : Nat)
  | node (l r : PTree)
  deriving DecidableEq, Repr, Inhabited

/-- Byte `i` of a little-endian page. -/
def pageByte (bits i : Nat) : UInt8 := UInt8.ofNat (bits >>> (8 * i))

/-- Replace byte `i` of a little-endian page. -/
def pageSet (bits i : Nat) (v : UInt8) : Nat :=
  bits ^^^ ((((bits >>> (8 * i)) % 256) ^^^ v.toNat) <<< (8 * i))

def pageList (bits span : Nat) : List UInt8 := (List.range span).map (pageByte bits)

/-- A page value written as little-endian 1024-byte chunks. Generated terms
use this form so that no numeric literal is large; the kernel evaluates it
with a handful of accelerated `Nat` operations. -/
def natChunks : List Nat → Nat
  | [] => 0
  | c :: cs => c + 2 ^ 8192 * natChunks cs

/-- The page whose first bytes are `xs`, least significant first. -/
def packLE : List UInt8 → Nat
  | [] => 0
  | x :: xs => x.toNat + 256 * packLE xs

namespace PTree

/-- Logical contents of a subtree covering `span` bytes. A `node` splits its
span in halves; a `page` or `zero` covers all of it. Total: no shape
invariant is required. -/
def toList : PTree → Nat → List UInt8
  | .zero, span => List.replicate span 0
  | .page bits, span => pageList bits span
  | .node l r, span => l.toList (span / 2) ++ r.toList (span - span / 2)

def read? : PTree → Nat → Nat → Option UInt8
  | .zero, span, i => if i < span then some 0 else none
  | .page bits, span, i => if i < span then some (pageByte bits i) else none
  | .node l r, span, i =>
    if i < span / 2 then l.read? (span / 2) i
    else r.read? (span - span / 2) (i - span / 2)

/-- Materialize the path to byte `i` of an all-zero span. `depth` only
bounds the shape; every depth denotes the same bytes. -/
def expand : Nat → Nat → Nat → UInt8 → PTree
  | 0, span, i, v => if i < span then .page (pageSet 0 i v) else .zero
  | d + 1, span, i, v =>
    if i < span / 2 then .node (expand d (span / 2) i v) .zero
    else .node .zero (expand d (span - span / 2) (i - span / 2) v)

def write : PTree → Nat → Nat → Nat → UInt8 → PTree
  | .zero, depth, span, i, v => expand depth span i v
  | .page bits, _, span, i, v => if i < span then .page (pageSet bits i v) else .page bits
  | .node l r, depth, span, i, v =>
    if i < span / 2 then .node (l.write (depth - 1) (span / 2) i v) r
    else .node l (r.write (depth - 1) (span - span / 2) (i - span / 2) v)

/-- Build a tree of the given depth from the first `span` bytes of a list
in one left-to-right pass, returning the unread remainder. -/
def build : Nat → Nat → List UInt8 → PTree × List UInt8
  | 0, span, xs => (.page (packLE (xs.take span)), xs.drop span)
  | d + 1, span, xs =>
    let l := build d (span / 2) xs
    let r := build d (span - span / 2) l.2
    (.node l.1 r.1, r.2)

end PTree

/-! ### Page arithmetic -/

private theorem testBit_lt_byte {x j : Nat} (hx : x < 2 ^ 8) (hj : 8 ≤ j) : x.testBit j = false :=
  Nat.testBit_lt_two_pow (Nat.lt_of_lt_of_le hx (Nat.pow_le_pow_right (by decide : 0 < 2) hj))

/-- The digit identity behind `pageSet`, by bit extensionality. -/
private theorem setDigit (bits i k v : Nat) (hv : v < 2 ^ 8) :
    ((bits ^^^ ((((bits >>> (8 * i)) % 2 ^ 8) ^^^ v) <<< (8 * i))) >>> (8 * k)) % 2 ^ 8 =
      if k = i then v else (bits >>> (8 * k)) % 2 ^ 8 := by
  have hd : ((bits >>> (8 * i)) % 2 ^ 8) ^^^ v < 2 ^ 8 :=
    Nat.xor_lt_two_pow (Nat.mod_lt _ (by decide)) hv
  apply Nat.eq_of_testBit_eq
  intro j
  rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftRight, Nat.testBit_xor, Nat.testBit_shiftLeft]
  by_cases hj : j < 8
  · by_cases hk : k = i
    · subst hk
      have e1 : 8 * k + j ≥ 8 * k := by omega
      have e2 : 8 * k + j - 8 * k = j := by omega
      rw [ite_eq_left rfl, Nat.testBit_xor, Nat.testBit_mod_two_pow, Nat.testBit_shiftRight, e2]
      simp only [hj, e1, decide_true, Bool.true_and]
      cases bits.testBit (8 * k + j) <;> cases v.testBit j <;> rfl
    · rw [ite_eq_right hk, Nat.testBit_mod_two_pow, Nat.testBit_shiftRight]
      have hz : (decide (8 * k + j ≥ 8 * i) &&
          ((((bits >>> (8 * i)) % 2 ^ 8) ^^^ v).testBit (8 * k + j - 8 * i))) = false := by
        by_cases hlt : k < i
        · have : ¬ 8 * k + j ≥ 8 * i := by omega
          simp only [this, decide_false, Bool.false_and]
        · rw [testBit_lt_byte hd (by omega), Bool.and_false]
      rw [hz, Bool.xor_false]
  · have hf : decide (j < 8) = false := by simp only [hj, decide_false]
    rw [hf, Bool.false_and]
    by_cases hk : k = i
    · rw [ite_eq_left hk, testBit_lt_byte hv (by omega)]
    · rw [ite_eq_right hk, Nat.testBit_mod_two_pow, hf, Bool.false_and]

theorem pageByte_pageSet (bits i k : Nat) (v : UInt8) :
    pageByte (pageSet bits i v) k = if k = i then v else pageByte bits k := by
  apply UInt8.toNat_inj.mp
  have h := setDigit bits i k v.toNat v.toNat_lt
  by_cases hk : k = i
  · rw [ite_eq_left hk] at h ⊢
    rw [pageByte, UInt8.toNat_ofNat']
    exact h
  · rw [ite_eq_right hk] at h ⊢
    rw [pageByte, pageByte, UInt8.toNat_ofNat', UInt8.toNat_ofNat']
    exact h

theorem pageByte_zero (i : Nat) : pageByte 0 i = 0 := by
  simp [pageByte]

@[simp] theorem length_pageList (bits span : Nat) : (pageList bits span).length = span := by
  simp [pageList]

theorem getElem?_pageList (bits span i : Nat) :
    (pageList bits span)[i]? = if i < span then some (pageByte bits i) else none := by
  by_cases h : i < span
  · rw [pageList, List.getElem?_map, List.getElem?_range h, ite_eq_left h]
    rfl
  · have hn : (List.range span)[i]? = none := by
      apply List.getElem?_eq_none
      rw [List.length_range]
      omega
    rw [pageList, List.getElem?_map, hn, ite_eq_right h]
    rfl

theorem pageList_zero (span : Nat) : pageList 0 span = List.replicate span 0 := by
  apply List.ext_getElem?
  intro i
  rw [getElem?_pageList, List.getElem?_replicate, pageByte_zero]

theorem pageList_pageSet (bits span i : Nat) (v : UInt8) :
    pageList (pageSet bits i v) span = (pageList bits span).set i v := by
  apply List.ext_getElem?
  intro k
  rw [List.getElem?_set, getElem?_pageList, getElem?_pageList, length_pageList, pageByte_pageSet]
  by_cases hk : k = i
  · subst hk
    by_cases h : k < span <;> simp [h]
  · have : ¬ i = k := fun e => hk e.symm
    simp [hk, this]

namespace PTree

@[simp] theorem length_toList (t : PTree) (span : Nat) : (t.toList span).length = span := by
  induction t generalizing span with
  | zero => simp [toList]
  | page bits => simp [toList]
  | node l r il ir =>
    simp only [toList, List.length_append, il, ir]
    omega

theorem read?_eq (t : PTree) (span i : Nat) : t.read? span i = (t.toList span)[i]? := by
  induction t generalizing span i with
  | zero => simp only [read?, toList, List.getElem?_replicate]
  | page bits => simp only [read?, toList, getElem?_pageList]
  | node l r il ir =>
    simp only [read?, toList, List.getElem?_append, length_toList, il, ir]

theorem toList_expand (d span i : Nat) (v : UInt8) :
    (expand d span i v).toList span = (List.replicate span 0).set i v := by
  induction d generalizing span i with
  | zero =>
    by_cases h : i < span
    · simp only [expand, h, ite_true, toList, pageList_pageSet, pageList_zero]
    · have hlen : (List.replicate span (0 : UInt8)).length ≤ i := by simp; omega
      simp only [expand, h, ite_false, toList, List.set_eq_of_length_le hlen]
  | succ d ih =>
    have split : List.replicate span (0 : UInt8) =
        List.replicate (span / 2) 0 ++ List.replicate (span - span / 2) 0 := by
      rw [List.replicate_append_replicate]
      congr 1
      omega
    by_cases h : i < span / 2
    · have hl : i < (List.replicate (span / 2) (0 : UInt8)).length := by simpa using h
      rw [expand, ite_eq_left h, toList, ih, toList, split, List.set_append, ite_eq_left hl]
    · have hl : ¬ i < (List.replicate (span / 2) (0 : UInt8)).length := by simpa using h
      rw [expand, ite_eq_right h, toList, ih, toList, split, List.set_append, ite_eq_right hl,
        List.length_replicate]

theorem toList_write (t : PTree) (depth span i : Nat) (v : UInt8) :
    (t.write depth span i v).toList span = (t.toList span).set i v := by
  induction t generalizing depth span i with
  | zero => exact toList_expand depth span i v
  | page bits =>
    by_cases h : i < span
    · simp only [write, h, ite_true, toList, pageList_pageSet]
    · have hlen : (pageList bits span).length ≤ i := by simp; omega
      simp only [write, h, ite_false, toList, List.set_eq_of_length_le hlen]
  | node l r il ir =>
    by_cases h : i < span / 2
    · have hl : i < (l.toList (span / 2)).length := by simpa using h
      rw [write, ite_eq_left h, toList, il, toList, List.set_append, ite_eq_left hl]
    · have hl : ¬ i < (l.toList (span / 2)).length := by simpa using h
      rw [write, ite_eq_right h, toList, ir, toList, List.set_append, ite_eq_right hl, length_toList]

theorem pageByte_packLE (xs : List UInt8) (i : Nat) (h : i < xs.length) :
    pageByte (packLE xs) i = xs[i] := by
  induction xs generalizing i with
  | nil => exact absurd h (Nat.not_lt_zero _)
  | cons x xs ih =>
    cases i with
    | zero =>
      apply UInt8.toNat_inj.mp
      rw [pageByte, UInt8.toNat_ofNat', packLE, Nat.mul_zero, Nat.shiftRight_zero,
        List.getElem_cons_zero]
      have := x.toNat_lt
      omega
    | succ j =>
      have hj : j < xs.length := Nat.lt_of_succ_lt_succ h
      have h8 : (x.toNat + 256 * packLE xs) >>> 8 = packLE xs := by
        have hx := x.toNat_lt
        rw [Nat.shiftRight_eq_div_pow]
        show (x.toNat + 256 * packLE xs) / 256 = packLE xs
        omega
      have e : 8 * (j + 1) = 8 + 8 * j := by omega
      have shift : (x.toNat + 256 * packLE xs) >>> (8 * (j + 1)) = packLE xs >>> (8 * j) := by
        rw [e, Nat.shiftRight_add, h8]
      rw [pageByte, packLE, shift, List.getElem_cons_succ]
      exact ih j hj

theorem pageList_packLE (xs : List UInt8) : pageList (packLE xs) xs.length = xs := by
  apply List.ext_getElem?
  intro i
  rw [getElem?_pageList]
  by_cases h : i < xs.length
  · rw [ite_eq_left h, pageByte_packLE xs i h, List.getElem?_eq_getElem h]
  · rw [ite_eq_right h, List.getElem?_eq_none (by omega)]

theorem build_spec (d span : Nat) (xs : List UInt8) (h : span ≤ xs.length) :
    (build d span xs).1.toList span = xs.take span ∧ (build d span xs).2 = xs.drop span := by
  induction d generalizing span xs with
  | zero =>
    refine ⟨?_, rfl⟩
    have hl : (xs.take span).length = span := by rw [List.length_take]; omega
    have := pageList_packLE (xs.take span)
    rw [hl] at this
    exact this
  | succ d ih =>
    have hl := ih (span / 2) xs (by omega)
    have hr := ih (span - span / 2) (xs.drop (span / 2)) (by rw [List.length_drop]; omega)
    simp only [build, toList, hl.1, hl.2, hr.1, hr.2, List.drop_drop]
    refine ⟨?_, ?_⟩
    · have e : span = span / 2 + (span - span / 2) := by omega
      conv => rhs; rw [e, List.take_add]
    · congr 1
      omega

end PTree

/-- A paged buffer: its byte length, the depth used when zero ranges are
first written, and the page tree. -/
structure PBuf where
  size : Nat
  depth : Nat
  tree : PTree
  deriving DecidableEq, Repr, Inhabited

namespace PBuf

def toList (b : PBuf) : List UInt8 := b.tree.toList b.size

/-- Logical projection onto the reference representation. Never needed to
compute a compact read or write. -/
def toBytes (b : PBuf) : ByteArray := ByteArray.mk b.toList.toArray

def read? : PBuf → Nat → Option UInt8
  | ⟨size, _, tree⟩, i => tree.read? size i

def read (b : PBuf) (i : Nat) : UInt8 := (b.read? i).getD default

/-- The unchanged fields are passed on by pattern matching, never as
projections of the previous buffer: a kernel projection of an unevaluated
update would otherwise re-walk the whole update history on every access. -/
def write : PBuf → Nat → UInt8 → PBuf
  | ⟨size, depth, tree⟩, i, v => ⟨size, depth, tree.write depth size i v⟩

def zeros (n depth : Nat) : PBuf := { size := n, depth, tree := .zero }

/-- Exact conversion from a reference buffer, in one pass. -/
def ofBytes (depth : Nat) (x : ByteArray) : PBuf :=
  { size := x.size, depth, tree := (PTree.build depth x.size x.data.toList).1 }

@[simp] theorem length_toList (b : PBuf) : b.toList.length = b.size :=
  PTree.length_toList _ _

@[simp] theorem size_refines (b : PBuf) : b.toBytes.size = b.size := by
  change b.toList.toArray.size = b.size
  rw [List.size_toArray, length_toList]

theorem data_toBytes (b : PBuf) : b.toBytes.data.toList = b.toList := rfl

theorem read?_eq (b : PBuf) (i : Nat) : b.read? i = b.toList[i]? := by
  cases b
  exact PTree.read?_eq _ _ _

theorem read_refines (b : PBuf) (i : Nat) : b.read i = b.toBytes.get! i := by
  change (b.read? i).getD default = b.toList.toArray[i]!
  rw [read?_eq, List.getElem!_toArray, List.getElem!_eq_getElem?_getD]

theorem toList_write (b : PBuf) (i : Nat) (v : UInt8) :
    (b.write i v).toList = b.toList.set i v := by
  cases b
  exact PTree.toList_write _ _ _ _ _

theorem write_refines (b : PBuf) (i : Nat) (v : UInt8) :
    (b.write i v).toBytes = b.toBytes.set! i v := by
  change ByteArray.mk (b.write i v).toList.toArray = ByteArray.mk (b.toList.toArray.set! i v)
  apply congrArg ByteArray.mk
  apply Array.toList_inj.mp
  simpa only [List.toList_toArray, Array.toList_set!] using toList_write b i v

@[simp] theorem write_size (b : PBuf) (i : Nat) (v : UInt8) : (b.write i v).size = b.size := by
  cases b
  rfl

@[simp] theorem write_depth (b : PBuf) (i : Nat) (v : UInt8) : (b.write i v).depth = b.depth := by
  cases b
  rfl

theorem zeros_refines (n depth : Nat) : (zeros n depth).toBytes = Svm.Bytes.zeros n := rfl

theorem ofBytes_refines (depth : Nat) (x : ByteArray) : (ofBytes depth x).toBytes = x := by
  cases x with
  | mk data =>
    change ByteArray.mk ((PTree.build depth data.size data.toList).1.toList data.size).toArray = _
    apply congrArg ByteArray.mk
    apply Array.toList_inj.mp
    rw [List.toList_toArray, (PTree.build_spec depth data.size data.toList (Nat.le_refl _)).1]
    exact List.take_length

def loadLE (b : PBuf) (off : Nat) : Nat → Nat
  | 0 => 0
  | n + 1 => (b.read off).toNat + 256 * loadLE b (off + 1) n

def storeLE (b : PBuf) (off v : Nat) : Nat → PBuf
  | 0 => b
  | n + 1 => storeLE (b.write off (UInt8.ofNat (v % 256))) (off + 1) (v / 256) n

theorem load_refines (b : PBuf) (off n : Nat) :
    b.loadLE off n = Svm.loadLE b.toBytes off n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih => simp only [loadLE, Svm.loadLE, read_refines, ih]

theorem store_refines (b : PBuf) (off v n : Nat) :
    (b.storeLE off v n).toBytes = Svm.storeLE b.toBytes off v n := by
  induction n generalizing b off v with
  | zero => rfl
  | succ n ih => simp only [storeLE, Svm.storeLE, ih, write_refines]

@[simp] theorem storeLE_size (b : PBuf) (off v n : Nat) : (b.storeLE off v n).size = b.size := by
  induction n generalizing b off v with
  | zero => rfl
  | succ n ih => simp only [storeLE, ih, write_size]

/-! ### Slices and block writes, as used by host calls -/

def sliceList (b : PBuf) (off : Nat) : Nat → List UInt8
  | 0 => []
  | n + 1 =>
    match b.read? off with
    | some x => x :: sliceList b (off + 1) n
    | none => []

/-- Up to `n` bytes starting at `off`, as a small reference buffer. -/
def slice (b : PBuf) (off n : Nat) : ByteArray := ByteArray.mk (b.sliceList off n).toArray

theorem sliceList_eq (b : PBuf) (off n : Nat) :
    b.sliceList off n = (b.toList.drop off).take n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih =>
    by_cases h : off < b.toList.length
    · have hr : b.read? off = some b.toList[off] := by
        rw [read?_eq]
        exact List.getElem?_eq_getElem h
      rw [sliceList, hr, List.drop_eq_getElem_cons h, List.take_succ_cons, ih]
    · have hr : b.read? off = none := by
        rw [read?_eq]
        exact List.getElem?_eq_none (Nat.le_of_not_lt h)
      rw [sliceList, hr, List.drop_eq_nil_of_le (Nat.le_of_not_lt h)]
      rfl

theorem slice_refines (b : PBuf) (off n : Nat) :
    b.slice off n = b.toBytes.extract off (off + n) := by
  apply ByteArray.ext
  apply Array.toList_inj.mp
  rw [ByteArray.data_extract, Array.toList_extract]
  change (b.sliceList off n).toArray.toList = _
  rw [List.toList_toArray, sliceList_eq, data_toBytes, List.extract_eq_take_drop,
    Nat.add_sub_cancel_left]

def writeList (b : PBuf) (off : Nat) : List UInt8 → PBuf
  | [] => b
  | x :: xs => writeList (b.write off x) (off + 1) xs

@[simp] theorem writeList_size (b : PBuf) (off : Nat) (xs : List UInt8) :
    (b.writeList off xs).size = b.size := by
  induction xs generalizing b off with
  | nil => rfl
  | cons x xs ih => simp only [writeList, ih, write_size]

private def setMany (l : List UInt8) (off : Nat) : List UInt8 → List UInt8
  | [] => l
  | x :: xs => setMany (l.set off x) (off + 1) xs

private theorem toList_writeList (b : PBuf) (off : Nat) (xs : List UInt8) :
    (b.writeList off xs).toList = setMany b.toList off xs := by
  induction xs generalizing b off with
  | nil => rfl
  | cons x xs ih => simp only [writeList, setMany, ih, toList_write]

private theorem length_setMany (l : List UInt8) (off : Nat) (xs : List UInt8) :
    (setMany l off xs).length = l.length := by
  induction xs generalizing l off with
  | nil => rfl
  | cons x xs ih => simp only [setMany, ih, List.length_set]

private theorem getElem?_setMany (l : List UInt8) (off : Nat) (xs : List UInt8) (k : Nat)
    (h : off + xs.length ≤ l.length) :
    (setMany l off xs)[k]? =
      if off ≤ k ∧ k < off + xs.length then xs[k - off]? else l[k]? := by
  induction xs generalizing l off with
  | nil =>
    have : ¬ (off ≤ k ∧ k < off + ([] : List UInt8).length) := by
      simp only [List.length_nil]; omega
    rw [setMany, ite_eq_right this]
  | cons x xs ih =>
    have hlen : (off + 1) + xs.length ≤ (l.set off x).length := by
      rw [List.length_set]; simp only [List.length_cons] at h; omega
    rw [setMany, ih (l.set off x) (off + 1) hlen, List.getElem?_set]
    simp only [List.length_cons] at h ⊢
    by_cases hk : k = off
    · subst hk
      have c1 : ¬ (k + 1 ≤ k ∧ k < k + 1 + xs.length) := by omega
      have c2 : k ≤ k ∧ k < k + (xs.length + 1) := by omega
      have c3 : k < l.length := by omega
      rw [ite_eq_right c1, ite_eq_left c2, Nat.sub_self]
      simp [c3]
    · by_cases hin : off + 1 ≤ k ∧ k < off + 1 + xs.length
      · have c2 : off ≤ k ∧ k < off + (xs.length + 1) := by omega
        have e : k - off = (k - (off + 1)) + 1 := by omega
        rw [ite_eq_left hin, ite_eq_left c2, e, List.getElem?_cons_succ]
      · have c2 : ¬ (off ≤ k ∧ k < off + (xs.length + 1)) := by omega
        have c3 : ¬ off = k := fun e => hk e.symm
        rw [ite_eq_right hin, ite_eq_right c2, ite_eq_right c3]

private theorem setMany_eq (l : List UInt8) (off : Nat) (xs : List UInt8)
    (h : off + xs.length ≤ l.length) :
    setMany l off xs = l.take off ++ xs ++ l.drop (off + xs.length) := by
  apply List.ext_getElem?
  intro k
  rw [getElem?_setMany l off xs k h, List.getElem?_append, List.getElem?_append]
  simp only [List.length_append, List.length_take, List.getElem?_take, List.getElem?_drop]
  have hm : min off l.length = off := by omega
  rw [hm]
  by_cases h1 : k < off
  · have c : ¬ (off ≤ k ∧ k < off + xs.length) := by omega
    have c2 : k < off + xs.length := by omega
    rw [ite_eq_right c, ite_eq_left c2, ite_eq_left h1, ite_eq_left h1]
  · by_cases h2 : k < off + xs.length
    · have c : off ≤ k ∧ k < off + xs.length := by omega
      rw [ite_eq_left c, ite_eq_left h2, ite_eq_right h1]
    · have c : ¬ (off ≤ k ∧ k < off + xs.length) := by omega
      rw [ite_eq_right c, ite_eq_right h2]
      congr 1
      omega

/-- The reference block copy, as a statement about lists. -/
private theorem copySlice_toList (src dest : ByteArray) (off : Nat) :
    (src.copySlice 0 dest off src.size).data.toList =
      dest.data.toList.take off ++ src.data.toList ++ dest.data.toList.drop (off + src.size) := by
  simp only [ByteArray.copySlice, Array.toList_append, Array.toList_extract,
    List.extract_eq_take_drop, List.drop_zero, Nat.zero_add, ByteArray.size_data, Nat.sub_zero,
    Nat.min_self]
  have t1 : src.data.toList.take src.size = src.data.toList := by
    apply List.take_of_length_le
    rw [Array.length_toList, ByteArray.size_data]
    exact Nat.le_refl _
  have t2 : (dest.data.toList.drop (off + src.size)).take (dest.size - (off + src.size)) =
      dest.data.toList.drop (off + src.size) := by
    apply List.take_of_length_le
    rw [List.length_drop, Array.length_toList, ByteArray.size_data]
    exact Nat.le_refl _
  rw [t1, t2]

/-- Copying a whole buffer over a destination that is not longer gives the
source. -/
theorem copySlice_cover (src dest : ByteArray) (h : dest.size ≤ src.size) :
    src.copySlice 0 dest 0 src.size = src := by
  apply ByteArray.ext
  apply Array.toList_inj.mp
  rw [copySlice_toList, List.take_zero, List.nil_append, Nat.zero_add,
    List.drop_eq_nil_of_le (by rw [Array.length_toList, ByteArray.size_data]; exact h),
    List.append_nil]

/-- Write `src` at `off`. In range this is a sequence of page writes; the
out-of-range case reproduces the reference result by conversion, so the
correspondence holds for every input. -/
def blit (b : PBuf) (off : Nat) (src : ByteArray) : PBuf :=
  if off + src.size ≤ b.size then b.writeList off src.data.toList
  else ofBytes b.depth (src.copySlice 0 b.toBytes off src.size)

theorem blit_refines (b : PBuf) (off : Nat) (src : ByteArray) :
    (b.blit off src).toBytes = src.copySlice 0 b.toBytes off src.size := by
  by_cases h : off + src.size ≤ b.size
  · rw [blit, ite_eq_left h]
    apply ByteArray.ext
    apply Array.toList_inj.mp
    rw [copySlice_toList, data_toBytes, data_toBytes, toList_writeList]
    exact setMany_eq b.toList off src.data.toList (by
      rw [Array.length_toList, ByteArray.size_data, length_toList]; exact h)
  · rw [blit, ite_eq_right h, ofBytes_refines]

end PBuf

/-! ### Word loads in one page operation

The bytewise `loadLE` mirrors the reference definition. `load` computes the
same value with one descent and one shift when the range lies inside a
single page, and is proved equal to `loadLE` for every input. -/

/-- The reference little-endian load, stated on a list. -/
def listLoad (l : List UInt8) (off : Nat) : Nat → Nat
  | 0 => 0
  | n + 1 => (l[off]?.getD default).toNat + 256 * listLoad l (off + 1) n

theorem listLoad_append_left (l r : List UInt8) (off n : Nat) (h : off + n ≤ l.length) :
    listLoad (l ++ r) off n = listLoad l off n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih =>
    rw [listLoad, listLoad, ih (off + 1) (by omega), List.getElem?_append_left (by omega)]

theorem listLoad_append_right (l r : List UInt8) (off n : Nat) (h : l.length ≤ off) :
    listLoad (l ++ r) off n = listLoad r (off - l.length) n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih =>
    have e : off + 1 - l.length = off - l.length + 1 := by omega
    rw [listLoad, listLoad, ih (off + 1) (by omega), List.getElem?_append_right h, e]

theorem listLoad_replicate_zero (span off n : Nat) :
    listLoad (List.replicate span (0 : UInt8)) off n = 0 := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih =>
    rw [listLoad, ih, List.getElem?_replicate]
    by_cases h : off < span
    · rw [ite_eq_left h]; rfl
    · rw [ite_eq_right h]; rfl

theorem listLoad_pageList (bits span off n : Nat) (h : off + n ≤ span) :
    listLoad (pageList bits span) off n = (bits >>> (8 * off)) % 256 ^ n := by
  induction n generalizing off with
  | zero => rw [listLoad, Nat.pow_zero, Nat.mod_one]
  | succ n ih =>
    have hoff : off < span := by omega
    have hdiv : (bits >>> (8 * off)) / 256 = bits >>> (8 * (off + 1)) := by
      have e : 8 * (off + 1) = 8 * off + 8 := by omega
      rw [e, Nat.shiftRight_add, Nat.shiftRight_eq_div_pow (bits >>> (8 * off)) 8]
    have hpow : 256 ^ (n + 1) = 256 * 256 ^ n := by rw [Nat.pow_succ, Nat.mul_comm]
    rw [listLoad, ih (off + 1) (by omega), getElem?_pageList, ite_eq_left hoff, hpow, Nat.mod_mul,
      hdiv]
    rfl

namespace PTree

/-- The value of an `n`-byte range that lies inside one leaf, else `none`. -/
def loadN? : PTree → Nat → Nat → Nat → Option Nat
  | .zero, span, off, n => if off + n ≤ span then some 0 else none
  | .page bits, span, off, n =>
    if off + n ≤ span then some ((bits >>> (8 * off)) % 256 ^ n) else none
  | .node l r, span, off, n =>
    if off + n ≤ span / 2 then l.loadN? (span / 2) off n
    else if span / 2 ≤ off then r.loadN? (span - span / 2) (off - span / 2) n
    else none

theorem loadN?_eq (t : PTree) (span off n v : Nat) (h : t.loadN? span off n = some v) :
    v = listLoad (t.toList span) off n := by
  induction t generalizing span off with
  | zero =>
    by_cases c : off + n ≤ span
    · rw [loadN?, ite_eq_left c] at h
      rw [toList, listLoad_replicate_zero]
      exact (Option.some.inj h).symm
    · rw [loadN?, ite_eq_right c] at h
      cases h
  | page bits =>
    by_cases c : off + n ≤ span
    · rw [loadN?, ite_eq_left c] at h
      rw [toList, listLoad_pageList bits span off n c]
      exact (Option.some.inj h).symm
    · rw [loadN?, ite_eq_right c] at h
      cases h
  | node l r il ir =>
    by_cases c : off + n ≤ span / 2
    · rw [loadN?, ite_eq_left c] at h
      rw [toList, listLoad_append_left _ _ _ _ (by rw [length_toList]; exact c)]
      exact il _ _ h
    · rw [loadN?, ite_eq_right c] at h
      by_cases c2 : span / 2 ≤ off
      · rw [ite_eq_left c2] at h
        have := ir _ _ h
        rw [toList, listLoad_append_right _ _ _ _ (by rw [length_toList]; exact c2), length_toList]
        exact this
      · rw [ite_eq_right c2] at h
        cases h

end PTree

namespace PBuf

theorem loadLE_eq_listLoad (b : PBuf) (off n : Nat) : b.loadLE off n = listLoad b.toList off n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih => rw [loadLE, listLoad, ih, read, read?_eq]

/-- Little-endian load: one page operation when possible. -/
def load : PBuf → Nat → Nat → Nat
  | ⟨size, depth, tree⟩, off, n =>
    match tree.loadN? size off n with
    | some v => v
    | none => loadLE ⟨size, depth, tree⟩ off n

theorem load_eq (b : PBuf) (off n : Nat) : b.load off n = b.loadLE off n := by
  cases b with
  | mk size depth tree =>
    rw [load]
    cases h : tree.loadN? size off n with
    | none => rfl
    | some v =>
      rw [loadLE_eq_listLoad]
      exact PTree.loadN?_eq tree size off n v h

theorem load_refines' (b : PBuf) (off n : Nat) : b.load off n = Svm.loadLE b.toBytes off n := by
  rw [load_eq, load_refines]

end PBuf

end ThusFast
