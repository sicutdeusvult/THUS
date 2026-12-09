import ThusFlatMemory
import Svm.Spec.Sbpf.Vm

/-! Compact full-state bridge for decoded sBPF memory instructions.
Reference input regions and their growth rule are retained; flat buffers
stay compact. The projection preserves registers, pc, frames, every memory
field and compute units. This module covers loads and stores, including
faults and charging, not a complete interpreter or syscall handler.
The reference semantics are from the pinned AGPLv3 lean-svm workspace. -/
namespace ThusCompact
open Svm

namespace FlatMemory

/-- Only the input array and resize counter may change during reference
growth. Keep the compact flat buffers rather than rebuilding them. -/
theorem grow_preserves_flat (cfg : MemCfg) (m : Memory) (addr : U64) (n : Nat) :
    (m.growForWrite cfg addr n).rodata = m.rodata ∧
    (m.growForWrite cfg addr n).stack = m.stack ∧
    (m.growForWrite cfg addr n).heap = m.heap := by
  -- Reduce the nested lets before splitting the reference rule. Each
  -- branch either returns m or updates only input and resizeDelta.
  simp only [Memory.growForWrite]
  split
  · exact ⟨rfl, rfl, rfl⟩
  · try dsimp only
    split
    · exact ⟨rfl, rfl, rfl⟩
    · try dsimp only
      split
      · exact ⟨rfl, rfl, rfl⟩
      · split
        · exact ⟨rfl, rfl, rfl⟩
        · try dsimp only
          split <;> exact ⟨rfl, rfl, rfl⟩

/-- Delegate the input-growth calculation to the exact reference rule.
It examines the input metadata and resize counter, not the flat buffers.
The input ByteArrays are still reference arrays, not compact buffers. -/
def grow (m : FlatMemory) (cfg : MemCfg) (addr : U64) (n : Nat) : FlatMemory :=
  let g := m.toMemory.growForWrite cfg addr n
  { m with input := g.input, resizeDelta := g.resizeDelta }

private theorem rebuild (g : Memory) (ro st hp : ByteArray)
    (hr : g.rodata = ro) (hs : g.stack = st) (hh : g.heap = hp) :
    ({ rodata := ro, stack := st, heap := hp, input := g.input,
       resizeDelta := g.resizeDelta } : Memory) = g := by
  rw [← hr, ← hs, ← hh]

theorem grow_refines (m : FlatMemory) (cfg : MemCfg) (addr : U64) (n : Nat) :
    (m.grow cfg addr n).toMemory = m.toMemory.growForWrite cfg addr n := by
  obtain ⟨hr, hs, hh⟩ := grow_preserves_flat cfg m.toMemory addr n
  exact rebuild _ _ _ _ hr hs hh

end FlatMemory

structure FlatMachine where
  reg : Vector U64 16
  pc : Nat
  frames : List Frame
  mem : FlatMemory

namespace FlatMachine

def toMachine (m : FlatMachine) : Machine :=
  { reg := m.reg, pc := m.pc, frames := m.frames, mem := m.mem.toMemory }

def getReg (m : FlatMachine) (r : Reg) : U64 := m.reg[r.val]'r.isLt
def setReg (m : FlatMachine) (r : Reg) (v : U64) : FlatMachine :=
  { m with reg := m.reg.set r.val v r.isLt }
def advance (m : FlatMachine) : FlatMachine := { m with pc := m.pc + 1 }
def setMem (m : FlatMachine) (mem : FlatMemory) : FlatMachine := { m with mem }
def operand (m : FlatMachine) : Operand → U64
  | .reg r => m.getReg r
  | .imm i => sx32 i

private theorem ref_reg (m : FlatMachine) (r : Reg) :
    m.toMachine.getReg r = m.getReg r := rfl
private theorem ref_mem (m : FlatMachine) : m.toMachine.mem = m.mem.toMemory := rfl
private theorem ref_operand (m : FlatMachine) (o : Operand) :
    o.sx m.toMachine = m.operand o := by
  cases o <;> rfl

end FlatMachine

inductive AccessResult where
  | next (m : FlatMachine)
  | fault (f : Fault)

def AccessResult.toRef : AccessResult → ExecResult
  | .next m => .next m.toMachine
  | .fault f => .fault f

def execLoad (p : Program) (m : FlatMachine) (sz : MemSz)
    (d src : Reg) (off : U16) : AccessResult :=
  let addr := m.getReg src + sx16 off
  match m.mem.translate p.memCfg addr sz.bytes false with
  | none => .fault (.accessViolation addr sz.bytes false)
  | some l => .next ((m.setReg d (m.mem.load l sz.bytes)).advance)

def execStore (p : Program) (m : FlatMachine) (sz : MemSz)
    (d : Reg) (off : U16) (src : Operand) : AccessResult :=
  let addr := m.getReg d + sx16 off
  let mem := m.mem.grow p.memCfg addr sz.bytes
  match mem.translate p.memCfg addr sz.bytes true with
  | none => .fault (.accessViolation addr sz.bytes true)
  | some l => .next ((m.setMem (mem.store l sz.bytes (m.operand src))).advance)

theorem execLoad_refines (p : Program) (m : FlatMachine) (sz : MemSz)
    (d src : Reg) (off : U16) :
    (execLoad p m sz d src off).toRef =
      Svm.exec p m.toMachine (.load sz d src off) := by
  simp only [execLoad, Svm.exec, FlatMachine.ref_reg, FlatMachine.ref_mem,
    ← FlatMemory.translate_refines, ← FlatMemory.load_refines]
  cases h : m.mem.translate p.memCfg (m.getReg src + sx16 off) sz.bytes false <;>
    simp only [h, AccessResult.toRef, FlatMachine.toMachine, FlatMachine.setReg,
      FlatMachine.advance, Machine.setReg, Machine.advance, Machine.setPc]

theorem execStore_refines (p : Program) (m : FlatMachine) (sz : MemSz)
    (d : Reg) (off : U16) (src : Operand) :
    (execStore p m sz d off src).toRef =
      Svm.exec p m.toMachine (.store sz d off src) := by
  simp only [execStore, Svm.exec, FlatMachine.ref_reg, FlatMachine.ref_mem,
    FlatMachine.ref_operand, ← FlatMemory.grow_refines,
    ← FlatMemory.translate_refines, ← FlatMemory.store_refines]
  cases h : (m.mem.grow p.memCfg (m.getReg d + sx16 off) sz.bytes).translate
      p.memCfg (m.getReg d + sx16 off) sz.bytes true <;>
    simp only [h, AccessResult.toRef, FlatMachine.toMachine, FlatMachine.setMem,
      FlatMachine.advance, Machine.setMem, Machine.advance, Machine.setPc]

structure FlatVmState where
  machine : FlatMachine
  cu : Nat

def FlatVmState.toRef (s : FlatVmState) : VmState :=
  { s.machine.toMachine with cu := s.cu }

private theorem vm_meter (s : FlatVmState) : s.toRef.cu = s.cu := rfl
private theorem vm_pc (s : FlatVmState) : s.toRef.pc = s.machine.pc := rfl
private theorem vm_machine (s : FlatVmState) : s.toRef.toMachine = s.machine.toMachine := rfl

inductive AccessStep where
  | next (s : FlatVmState)
  | fault (f : Fault) (s : FlatVmState)

def AccessStep.toRef : AccessStep → StepResult
  | .next s => .next s.toRef
  | .fault f s => .fault f s.toRef

def AccessResult.withCu (r : AccessResult) (before : FlatMachine) (cu : Nat) : AccessStep :=
  match r with
  | .next m => .next ⟨m, cu⟩
  | .fault f => .fault f ⟨before, cu⟩

theorem withCu_refines (r : AccessResult) (before : FlatMachine) (cu : Nat) :
    (r.withCu before cu).toRef = r.toRef.withCu before.toMachine cu := by
  cases r <;> rfl

/-- Whole reference step, including failed access and pre-fault state,
with explicit fetch/decode facts rather than a trusted native result. -/
theorem stepLoad_refines (p : Program) (s : FlatVmState) (cu : Nat)
    (sz : MemSz) (d src : Reg) (off : U16) (w : U64)
    (meter : s.cu = cu + 1) (word : p.text[s.machine.pc]? = some w)
    (decoded : decode p.version (RawInstr.ofWord w) = some (.load sz d src off)) :
    ((execLoad p s.machine sz d src off).withCu s.machine cu).toRef = Svm.step p s.toRef := by
  rw [withCu_refines, execLoad_refines]
  -- Use the projected Machine PC in the fetch equality, not just
  -- the outer VmState projection which simp may already have reduced.
  have fetch : p.text[s.machine.toMachine.pc]? = some w := word
  simp only [Svm.step, vm_meter, vm_machine, meter, fetch, decoded]

theorem stepStore_refines (p : Program) (s : FlatVmState) (cu : Nat)
    (sz : MemSz) (d : Reg) (off : U16) (src : Operand) (w : U64)
    (meter : s.cu = cu + 1) (word : p.text[s.machine.pc]? = some w)
    (decoded : decode p.version (RawInstr.ofWord w) = some (.store sz d off src)) :
    ((execStore p s.machine sz d off src).withCu s.machine cu).toRef = Svm.step p s.toRef := by
  rw [withCu_refines, execStore_refines]
  have fetch : p.text[s.machine.toMachine.pc]? = some w := word
  simp only [Svm.step, vm_meter, vm_machine, meter, fetch, decoded]

/-- Partial executable stepper: none means unsupported by this compact
module, NOT an instruction failure or permission to skip an instruction.
Positive meter and a decoded load/store are required. -/
def stepAccess? (p : Program) (s : FlatVmState) : Option AccessStep :=
  match s.cu with
  | 0 => none
  | cu + 1 =>
    match p.text[s.machine.pc]? with
    | none => none
    | some w =>
      match decode p.version (RawInstr.ofWord w) with
      | some (.load sz d src off) => some ((execLoad p s.machine sz d src off).withCu s.machine cu)
      | some (.store sz d off src) => some ((execStore p s.machine sz d off src).withCu s.machine cu)
      | _ => none

/-- Every produced compact step refines the complete reference step.
No result is claimed for a non-memory instruction. -/
theorem stepAccess_sound (p : Program) (s : FlatVmState) (result : AccessStep)
    (accepted : stepAccess? p s = some result) : result.toRef = Svm.step p s.toRef := by
  cases hc : s.cu with
  | zero => simp [stepAccess?, hc] at accepted
  | succ cu =>
    cases hw : p.text[s.machine.pc]? with
    | none => simp [stepAccess?, hc, hw] at accepted
    | some w =>
      cases hd : decode p.version (RawInstr.ofWord w) with
      | none => simp [stepAccess?, hc, hw, hd] at accepted
      | some ins =>
        cases ins <;> simp [stepAccess?, hc, hw, hd] at accepted
        all_goals
          subst result
          first
          | exact stepLoad_refines p s cu _ _ _ _ w hc hw hd
          | exact stepStore_refines p s cu _ _ _ _ w hc hw hd

/-- A real reference-scale stack, with a small synthetic store/load
program. No kernel expansion of the 262144-byte flat stack is needed
for the compact execution. This is not a Stake trace certificate. -/
def accessProgram : Program :=
  { version := .v0, text := #[0x12345678fff80a7a, 0x00000000fff8a079]
    entryPc := 0, textOff := 0, isCalldest := fun _ => false
    isSyscall := fun _ => false, vasAdjust := true }

def accessState (framePtr : U64) : FlatVmState :=
  { machine := { reg := (Vector.replicate 16 (0 : U64)).set 10 framePtr
                 pc := 0, frames := [],
                 mem := { rodata := .fill 8 0, stack := .fill stackMax 0,
                          heap := .fill 32768 0, input := #[] } }
    cu := 2 }

def compactRoundtrip : Bool :=
  match stepAccess? accessProgram (accessState 0x200001000) with
  | some (.next s) =>
    match stepAccess? accessProgram s with
    | some (.next t) =>
      t.machine.getReg 0 == 0x12345678 && t.machine.pc == 2 && t.cu == 0 &&
      t.machine.mem.stack.size == 262144 &&
      t.machine.mem.stack.loadLE 4088 8 == 0x12345678 &&
      t.machine.mem.stack.loadLE 4087 1 == 0 &&
      t.machine.mem.stack.loadLE 4096 1 == 0
    | _ => false
  | _ => false

def readonlyFault : Bool :=
  match stepAccess? accessProgram (accessState 0x100000008) with
  | some (.fault (.accessViolation addr n write) s) =>
    addr == 0x100000000 && n == 8 && write && s.cu == 1 && s.machine.pc == 0 &&
      s.machine.mem.rodata.size == 8
  | _ => false

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem compact_roundtrip : compactRoundtrip = true := by decide +kernel

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem readonly_fault : readonlyFault = true := by decide +kernel

theorem unsupported_is_none :
    stepAccess? {accessProgram with text := #[0x95]} (accessState 0x200001000) = none := by
  rfl

end ThusCompact
