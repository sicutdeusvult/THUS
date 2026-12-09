import Svm.Spec.Sbpf.Memory

/-! Compact persistent buffers for kernel-friendly proof reduction. A fill
represents an arbitrary-length uniform run without allocating its logical
list. Concatenation is structural; only the semantic projection toBytes
materializes the reference representation. No new axiom or change to Lean's
trusted kernel. The load/store bridge covers out-of-bounds reference
get!/set! behavior as well as in-bounds operations. -/
namespace ThusCompact
open Svm

inductive Buffer where
  | fill (length : Nat) (value : UInt8)
  | leaf (values : List UInt8)
  | join (left right : Buffer)
  deriving DecidableEq, Repr

namespace Buffer

def size : Buffer → Nat
  | .fill n _ => n
  | .leaf xs => xs.length
  | .join a b => a.size + b.size

def flatten : Buffer → List UInt8
  | .fill n v => List.replicate n v
  | .leaf xs => xs
  | .join a b => a.flatten ++ b.flatten

def read? : Buffer → Nat → Option UInt8
  | .fill n v, i => if i < n then some v else none
  | .leaf xs, i => xs[i]?
  | .join a b, i => if i < a.size then a.read? i else b.read? (i-a.size)

def read (b : Buffer) (i : Nat) : UInt8 :=
  (b.read? i).getD default

def write : Buffer → Nat → UInt8 → Buffer
  | .fill n old, i, v =>
    if i < n then
      if v = old then .fill n old
      else .join (.fill i old) (.join (.leaf [v]) (.fill (n-(i+1)) old))
    else .fill n old
  | .leaf xs, i, v => .leaf (xs.set i v)
  | .join a b, i, v =>
    if i < a.size then .join (a.write i v) b
    else .join a (b.write (i-a.size) v)

/-- Logical projection, not used to compute compact reads or writes. -/
def toBytes (b : Buffer) : ByteArray :=
  ByteArray.mk b.flatten.toArray

@[simp] theorem flatten_size (b : Buffer) : b.flatten.length = b.size := by
  induction b with
  | fill n v => simp [flatten, size]
  | leaf xs => rfl
  | join a b ia ib => simp only [flatten, size, List.length_append, ia, ib]

@[simp] theorem size_refines (b : Buffer) : b.toBytes.size = b.size := by
  change b.flatten.toArray.size = b.size
  rw [List.size_toArray, flatten_size]

theorem readOption_refines (b : Buffer) (i : Nat) :
    b.read? i = b.flatten[i]? := by
  induction b generalizing i with
  | fill n v => simp only [read?, flatten, List.getElem?_replicate]
  | leaf xs => rfl
  | join a b ia ib =>
    simp only [read?, flatten, List.getElem?_append, flatten_size, ia, ib]

theorem read_refines (b : Buffer) (i : Nat) :
    b.read i = b.toBytes.get! i := by
  change (b.read? i).getD default = b.flatten.toArray[i]!
  rw [readOption_refines, List.getElem!_toArray, List.getElem!_eq_getElem?_getD]

theorem flatten_write (b : Buffer) (i : Nat) (v : UInt8) :
    (b.write i v).flatten = b.flatten.set i v := by
  induction b generalizing i with
  | fill n old =>
    by_cases h : i < n
    · by_cases eq : v = old
      · subst v
        simp [write, flatten, h]
      · simp [write, flatten, h, eq, List.set_eq_take_append_cons_drop,
          Nat.min_eq_left (Nat.le_of_lt h)]
    · simp [write, flatten, h, List.set_eq_take_append_cons_drop]
  | leaf xs => rfl
  | join a b ia ib =>
    by_cases h : i < a.size
    · have hflat : i < a.flatten.length := by simpa only [flatten_size] using h
      rw [write, ite_eq_left h, flatten, flatten,
        List.set_append, ite_eq_left hflat, ia]
    · have hflat : ¬ i < a.flatten.length := by simpa only [flatten_size] using h
      rw [write, ite_eq_right h, flatten, flatten,
        List.set_append, ite_eq_right hflat, flatten_size, ib]

theorem write_refines (b : Buffer) (i : Nat) (v : UInt8) :
    (b.write i v).toBytes = b.toBytes.set! i v := by
  change ByteArray.mk (b.write i v).flatten.toArray =
    ByteArray.mk (b.flatten.toArray.set! i v)
  apply congrArg ByteArray.mk
  apply Array.toList_inj.mp
  simpa only [List.toList_toArray, Array.toList_set!] using flatten_write b i v

@[simp] theorem write_size (b : Buffer) (i : Nat) (v : UInt8) :
    (b.write i v).size = b.size := by
  rw [← flatten_size, flatten_write, List.length_set, flatten_size]

def loadLE (b : Buffer) (off : Nat) : Nat → Nat
  | 0 => 0
  | n+1 => (b.read off).toNat + 256 * loadLE b (off+1) n

def storeLE (b : Buffer) (off v : Nat) : Nat → Buffer
  | 0 => b
  | n+1 => storeLE (b.write off (UInt8.ofNat (v % 256))) (off+1) (v/256) n

theorem load_refines (b : Buffer) (off n : Nat) :
    b.loadLE off n = Svm.loadLE b.toBytes off n := by
  induction n generalizing off with
  | zero => rfl
  | succ n ih => simp only [loadLE, Svm.loadLE, read_refines, ih]

theorem store_refines (b : Buffer) (off v n : Nat) :
    (b.storeLE off v n).toBytes = Svm.storeLE b.toBytes off v n := by
  induction n generalizing b off v with
  | zero => rfl
  | succ n ih => simp only [storeLE, Svm.storeLE, ih, write_refines]

theorem zeros_refines (n : Nat) :
    (Buffer.fill n 0).toBytes = Svm.Bytes.zeros n := rfl

/-- Generic full-memory load and store correspondence for any region whose
reference bytes have the supplied compact representation. Translation and
growing regions are separate proof obligations, not assumed here. -/
theorem memory_load_refines (m : Memory) (l : Loc) (n : Nat) (b : Buffer)
    (link : m.bytes l.region = b.toBytes) :
    m.load l n = UInt64.ofNat (b.loadLE l.off n) := by
  simp only [Memory.load, loadLE64, link, load_refines]

theorem memory_store_refines (m : Memory) (l : Loc) (n : Nat) (v : UInt64)
    (b : Buffer) (link : m.bytes l.region = b.toBytes) :
    m.store l n v = m.setBytes l.region (b.storeLE l.off v.toNat n).toBytes := by
  simp only [Memory.store, storeLE64, link, store_refines]

/-- Load-after-store bridge without evaluating a single large reference
buffer. This is the rewriting foundation for later VM checkpoint proofs. -/
theorem load_store_refines (b : Buffer) (off v n pos width : Nat) :
    (b.storeLE off v n).loadLE pos width =
      Svm.loadLE (Svm.storeLE b.toBytes off v n) pos width := by
  rw [load_refines, store_refines]

def largeStack : Buffer := .fill Svm.stackMax 0
def largeWritten : Buffer := largeStack.storeLE 4094 0x1122334455667788 8

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem large_compact_roundtrip :
    largeWritten.size = 262144 ∧
    largeWritten.loadLE 4094 8 = 0x1122334455667788 ∧
    largeWritten.loadLE 4093 1 = 0 ∧ largeWritten.loadLE 4102 1 = 0 := by
  decide +kernel

/-- The same result in the unmodified reference semantics, with no large
array reduction required to transport the compact proof. -/
theorem large_reference_roundtrip :
    Svm.loadLE (Svm.storeLE (Svm.Bytes.zeros Svm.stackMax) 4094 0x1122334455667788 8)
      4094 8 = 0x1122334455667788 := by
  calc
    _ = (largeStack.storeLE 4094 0x1122334455667788 8).loadLE 4094 8 := by
      exact (load_store_refines largeStack 4094 0x1122334455667788 8 4094 8).symm
    _ = _ := large_compact_roundtrip.2.1

end Buffer
end ThusCompact
