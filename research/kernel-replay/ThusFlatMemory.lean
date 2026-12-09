import ThusCompactBuffer

/-! Compact backing for flat VM regions; unchanged reference input regions
are retained. Translation uses sizes, not flattened stack/heap/rodata.
Growth, syscall handling and full-state step correspondence remain separate. -/
namespace ThusCompact
open Svm

structure FlatMemory where
  rodata : Buffer
  stack : Buffer
  heap : Buffer
  input : Array InputRegion
  resizeDelta : Int := 0

namespace FlatMemory

def toMemory (m : FlatMemory) : Memory :=
  { rodata := m.rodata.toBytes, stack := m.stack.toBytes,
    heap := m.heap.toBytes, input := m.input, resizeDelta := m.resizeDelta }

def inputIdx (m : FlatMemory) (offset : Nat) : Nat :=
  (m.input.findIdx? fun r => offset < r.vaddrOffset + r.addressSpaceReserved).getD
    (m.input.size - 1)

/-- Exact reference translation; not a write-growth implementation. -/
def translate (cfg : MemCfg) (m : FlatMemory) (vaddr : U64) (sz : Nat) (write : Bool) :
    Option Loc :=
  let region := (vaddr >>> 32).toNat
  let offset := (vaddr &&& 0xffffffff).toNat
  let flat (rid : RegionId) (size off : Nat) : Option Loc :=
    if sz ≤ size - min off size then some ⟨rid, off⟩ else none
  let rodata := flat .rodata (if write then 0 else m.rodata.size) offset
  let unmapped := flat .unmapped 0 offset
  match region with
  | 0 => if cfg.lowerRodata then rodata else unmapped
  | 1 => if cfg.lowerRodata then unmapped else rodata
  | 2 =>
    if cfg.stackGaps then
      if (offset / 0x1000) % 2 = 1 then none
      else flat .stack m.stack.size ((offset / 0x1000) * 0x800 + offset % 0x1000)
    else flat .stack m.stack.size offset
  | 3 => flat .heap m.heap.size offset
  | 4 =>
    let idx := m.inputIdx offset
    match m.input[idx]? with
    | none => none
    | some r =>
      let inRegion := r.data.size - (offset - r.vaddrOffset)
      if sz > inRegion then none
      else if write && !r.writable then none
      else some ⟨.input idx, offset - r.vaddrOffset⟩
  | _ => unmapped

theorem translate_refines (m : FlatMemory) (cfg : MemCfg) (vaddr : U64)
    (sz : Nat) (write : Bool) :
    m.translate cfg vaddr sz write = m.toMemory.translate cfg vaddr sz write := by
  simp only [translate, Memory.translate, toMemory, inputIdx, Memory.inputIdx, Buffer.size_refines]
  -- The two independently compiled Nat matches have identical branches,
  -- but their matcher definitions do not reduce on a symbolic region.
  generalize (vaddr >>> 32).toNat = region
  cases region with
  | zero => rfl
  | succ r =>
    cases r with
    | zero => rfl
    | succ r =>
      cases r with
      | zero => rfl
      | succ r =>
        cases r with
        | zero => rfl
        | succ r =>
          cases r with
          | zero => rfl
          | succ r => rfl

def load (m : FlatMemory) (l : Loc) (n : Nat) : U64 :=
  match l.region with
  | .rodata => UInt64.ofNat (m.rodata.loadLE l.off n)
  | .stack => UInt64.ofNat (m.stack.loadLE l.off n)
  | .heap => UInt64.ofNat (m.heap.loadLE l.off n)
  | .unmapped => loadLE64 ByteArray.empty l.off n
  | .input i => loadLE64 ((m.input[i]?.map (·.data)).getD ByteArray.empty) l.off n

theorem load_refines (m : FlatMemory) (l : Loc) (n : Nat) :
    m.load l n = m.toMemory.load l n := by
  cases l with
  | mk region off =>
    cases region <;> simp only [load, Memory.load, Memory.bytes, toMemory, loadLE64, Buffer.load_refines]

/-- Post-translation store; permission and growth still belong to translation
and the reference growth operation, not to this raw backing-store update. -/
def store (m : FlatMemory) (l : Loc) (n : Nat) (v : U64) : FlatMemory :=
  match l.region with
  | .unmapped | .rodata => m
  | .stack => { m with stack := m.stack.storeLE l.off v.toNat n }
  | .heap => { m with heap := m.heap.storeLE l.off v.toNat n }
  | .input i =>
    let data := (m.input[i]?.map (·.data)).getD ByteArray.empty
    { m with input := m.input.modify i fun x => { x with data := storeLE64 data l.off v n } }

theorem store_refines (m : FlatMemory) (l : Loc) (n : Nat) (v : U64) :
    (m.store l n v).toMemory = m.toMemory.store l n v := by
  cases l with
  | mk region off =>
    cases region <;> simp only [store, toMemory, Memory.store, Memory.setBytes,
      Memory.bytes, storeLE64, Buffer.store_refines]

private def exampleMemory : FlatMemory :=
  { rodata := .leaf [0x12, 0x34], stack := .fill stackMax 0, heap := .fill 8 0,
    input := #[{ vaddrOffset := 0, data := ByteArray.mk #[1, 2],
                 addressSpaceReserved := 8, writable := false }] }

private def exampleCfg : MemCfg := { lowerRodata := false, stackGaps := true }

theorem flat_boundaries :
    exampleMemory.translate exampleCfg 0x100000000 2 false = some ⟨.rodata, 0⟩ ∧
    exampleMemory.translate exampleCfg 0x100000000 1 true = none ∧
    exampleMemory.translate exampleCfg 0x200001000 1 false = none ∧
    exampleMemory.translate exampleCfg 0x200002000 1 true = some ⟨.stack, 4096⟩ ∧
    exampleMemory.translate exampleCfg 0x300000008 1 false = none ∧
    exampleMemory.translate exampleCfg 0x500000000 0 false = some ⟨.unmapped, 0⟩ := by
  decide +kernel

theorem input_boundaries :
    exampleMemory.translate exampleCfg 0x400000000 2 false = some ⟨.input 0, 0⟩ ∧
    exampleMemory.translate exampleCfg 0x400000000 1 true = none ∧
    exampleMemory.translate exampleCfg 0x400000001 2 false = none := by
  decide +kernel

theorem compact_stack_store :
    (exampleMemory.store ⟨.stack, 4094⟩ 8 0x1122334455667788).load
      ⟨.stack, 4094⟩ 8 = 0x1122334455667788 := by
  decide +kernel

end FlatMemory
end ThusCompact
