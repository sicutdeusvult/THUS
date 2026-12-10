import ThusPaged
import ThusFlatStep
import ThusKernelSlice

/-! A kernel-efficient sBPF interpreter and its refinement to the pinned
reference semantics.

All four VM regions are paged (`ThusPaged`): the read-only image is shared
and immutable, stack/heap/input live in the state. Instruction words are
fetched from the image by one page operation; the reference `Program.text`
array is never reduced. Load/store are executed on the paged regions;
every other instruction is executed by the unmodified reference `Svm.exec`
on a memoryless shadow machine (`ThusCompact.control_memory`).

`stepFast_refines` states equality of the *complete* reference step result,
including faults and the pre-fault state. No axiom is added. -/
namespace ThusFast
open Svm

deriving instance DecidableEq for Svm.Frame

/-- One input sub-region with paged contents. -/
structure FInput where
  vaddrOffset : Nat
  data : PBuf
  addressSpaceReserved : Nat
  writable : Bool
  hostBase : Nat
  deriving DecidableEq, Repr

namespace FInput

def toRef (r : FInput) : InputRegion :=
  { vaddrOffset := r.vaddrOffset, data := r.data.toBytes
    addressSpaceReserved := r.addressSpaceReserved, writable := r.writable
    hostBase := r.hostBase }

/-- Exact conversion from a reference region (used only off the fast path). -/
def ofRef (r : InputRegion) : FInput :=
  { vaddrOffset := r.vaddrOffset, data := PBuf.ofBytes 0 r.data
    addressSpaceReserved := r.addressSpaceReserved, writable := r.writable
    hostBase := r.hostBase }

theorem toRef_ofRef (r : InputRegion) : (ofRef r).toRef = r := by
  cases r
  simp only [ofRef, toRef, PBuf.ofBytes_refines]

end FInput

/-- The mutable VM regions. The read-only image is a separate parameter. -/
structure FMem where
  stack : PBuf
  heap : PBuf
  input : Array FInput
  resizeDelta : Int
  deriving DecidableEq, Repr

namespace FMem

def toMemory (ro : PBuf) (m : FMem) : Memory :=
  { rodata := ro.toBytes, stack := m.stack.toBytes, heap := m.heap.toBytes
    input := m.input.map FInput.toRef, resizeDelta := m.resizeDelta }

def inputIdx (m : FMem) (offset : Nat) : Nat :=
  (m.input.findIdx? fun r => offset < r.vaddrOffset + r.addressSpaceReserved).getD
    (m.input.size - 1)

theorem inputIdx_refines (ro : PBuf) (m : FMem) (offset : Nat) :
    m.inputIdx offset = (m.toMemory ro).inputIdx offset := by
  simp only [inputIdx, Memory.inputIdx, toMemory, Array.findIdx?_map, Array.size_map]
  rfl

theorem input_get (ro : PBuf) (m : FMem) (i : Nat) :
    (m.toMemory ro).input[i]? = m.input[i]?.map FInput.toRef := by
  simp only [toMemory, Array.getElem?_map]

/-- The reference address translation, reading only region sizes. -/
def translate (ro : PBuf) (cfg : MemCfg) (m : FMem) (vaddr : U64) (sz : Nat) (write : Bool) :
    Option Loc :=
  let region := (vaddr >>> 32).toNat
  let offset := (vaddr &&& 0xffffffff).toNat
  let flat (rid : RegionId) (size off : Nat) : Option Loc :=
    if sz ≤ size - min off size then some ⟨rid, off⟩ else none
  let rodata := flat .rodata (if write then 0 else ro.size) offset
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

theorem translate_refines (ro : PBuf) (m : FMem) (cfg : MemCfg) (vaddr : U64)
    (sz : Nat) (write : Bool) :
    m.translate ro cfg vaddr sz write = (m.toMemory ro).translate cfg vaddr sz write := by
  have hget := input_get ro m (m.inputIdx (vaddr &&& 0xffffffff).toNat)
  rw [inputIdx_refines ro] at hget
  simp only [translate, Memory.translate, inputIdx_refines ro]
  -- The two independently compiled Nat matches have identical branches,
  -- but their matcher definitions do not reduce on a symbolic region.
  generalize (vaddr >>> 32).toNat = region
  cases region with
  | zero => simp only [toMemory, PBuf.size_refines]
  | succ r =>
    cases r with
    | zero => simp only [toMemory, PBuf.size_refines]
    | succ r =>
      cases r with
      | zero => simp only [toMemory, PBuf.size_refines]
      | succ r =>
        cases r with
        | zero => simp only [toMemory, PBuf.size_refines]
        | succ r =>
          cases r with
          | zero =>
            simp only [hget]
            cases m.input[(m.toMemory ro).inputIdx (vaddr &&& 0xffffffff).toNat]? with
            | none => rfl
            | some x => simp only [Option.map, FInput.toRef, PBuf.size_refines]
          | succ r => rfl

def load (ro : PBuf) (m : FMem) (l : Loc) (n : Nat) : U64 :=
  match l.region with
  | .rodata => UInt64.ofNat (ro.load l.off n)
  | .stack => UInt64.ofNat (m.stack.load l.off n)
  | .heap => UInt64.ofNat (m.heap.load l.off n)
  | .unmapped => loadLE64 ByteArray.empty l.off n
  | .input i =>
    match m.input[i]? with
    | some r => UInt64.ofNat (r.data.load l.off n)
    | none => loadLE64 ByteArray.empty l.off n

theorem load_refines (ro : PBuf) (m : FMem) (l : Loc) (n : Nat) :
    m.load ro l n = (m.toMemory ro).load l n := by
  cases l with
  | mk region off =>
    cases region with
    | input i =>
      simp only [load, Memory.load, Memory.bytes, loadLE64, input_get]
      cases m.input[i]? with
      | none => rfl
      | some r => simp only [Option.map, Option.getD, FInput.toRef, PBuf.load_refines']
    | _ => simp only [load, Memory.load, Memory.bytes, toMemory, loadLE64, PBuf.load_refines']

/-- Post-translation store. The unchanged regions are passed on by pattern
matching, not as projections of the previous memory. -/
def store : FMem → Loc → Nat → U64 → FMem
  | ⟨stack, heap, input, delta⟩, l, n, v =>
    match l.region with
    | .unmapped | .rodata => ⟨stack, heap, input, delta⟩
    | .stack => ⟨stack.storeLE l.off v.toNat n, heap, input, delta⟩
    | .heap => ⟨stack, heap.storeLE l.off v.toNat n, input, delta⟩
    | .input i =>
      ⟨stack, heap,
        input.modify i fun x => { x with data := x.data.storeLE l.off v.toNat n }, delta⟩

/-- Updating one paged region commutes with the reference projection. -/
theorem modify_toRef (input : Array FInput) (i : Nat) (gf : FInput → FInput)
    (g : InputRegion → InputRegion)
    (h : ∀ r, input[i]? = some r → (gf r).toRef = g r.toRef) :
    (input.modify i gf).map FInput.toRef = (input.map FInput.toRef).modify i g := by
  apply Array.ext_getElem?
  intro j
  rw [Array.getElem?_map, Array.getElem?_modify, Array.getElem?_modify, Array.getElem?_map]
  by_cases hij : i = j
  · subst hij
    rw [ite_eq_left rfl, ite_eq_left rfl]
    cases hr : input[i]? with
    | none => rfl
    | some r => simp only [Option.map, h r hr]
  · rw [ite_eq_right hij, ite_eq_right hij]

theorem store_refines (ro : PBuf) (m : FMem) (l : Loc) (n : Nat) (v : U64) :
    (m.store l n v).toMemory ro = (m.toMemory ro).store l n v := by
  cases m with
  | mk stack heap input delta =>
    cases l with
    | mk region off =>
      cases region with
      | input i =>
        simp only [store, toMemory, Memory.store, Memory.setBytes, Memory.bytes, storeLE64]
        congr 1
        apply modify_toRef
        intro r hr
        simp only [Array.getElem?_map, hr, Option.map, Option.getD, FInput.toRef,
          PBuf.store_refines]
      | _ => simp only [store, toMemory, Memory.store, Memory.setBytes, Memory.bytes, storeLE64,
          PBuf.store_refines]

/-- Input growth applies only with `virtual_address_space_adjustments` and
an input-region address. Otherwise the memory is returned unchanged, as in
the reference; the general case reproduces the reference result exactly. -/
def grow (ro : PBuf) (m : FMem) (cfg : MemCfg) (addr : U64) (n : Nat) : FMem :=
  if !cfg.vasAdjust || addr >>> 32 ≠ 4 then m
  else
    let g := (m.toMemory ro).growForWrite cfg addr n
    { stack := m.stack, heap := m.heap, input := g.input.map FInput.ofRef
      resizeDelta := g.resizeDelta }

private theorem rebuild (g : Memory) (r s h : ByteArray)
    (hr : g.rodata = r) (hs : g.stack = s) (hh : g.heap = h) :
    ({ rodata := r, stack := s, heap := h, input := g.input,
       resizeDelta := g.resizeDelta } : Memory) = g := by
  rw [← hr, ← hs, ← hh]

theorem grow_refines (ro : PBuf) (m : FMem) (cfg : MemCfg) (addr : U64) (n : Nat) :
    (m.grow ro cfg addr n).toMemory ro = (m.toMemory ro).growForWrite cfg addr n := by
  by_cases c : (!cfg.vasAdjust || addr >>> 32 ≠ 4) = true
  · rw [grow, ite_eq_left c, Memory.growForWrite, ite_eq_left c]
  · rw [grow, ite_eq_right c]
    obtain ⟨hr, hs, hh⟩ :=
      ThusCompact.FlatMemory.grow_preserves_flat cfg (m.toMemory ro) addr n
    have hmap : ((((m.toMemory ro).growForWrite cfg addr n).input.map FInput.ofRef).map
        FInput.toRef) = ((m.toMemory ro).growForWrite cfg addr n).input := by
      rw [Array.map_map]
      exact Array.map_id'' (fun x => FInput.toRef_ofRef x) _
    show ({ rodata := ro.toBytes, stack := m.stack.toBytes, heap := m.heap.toBytes
            input := (((m.toMemory ro).growForWrite cfg addr n).input.map FInput.ofRef).map
              FInput.toRef
            resizeDelta := ((m.toMemory ro).growForWrite cfg addr n).resizeDelta } : Memory) = _
    rw [hmap]
    exact rebuild _ ro.toBytes m.stack.toBytes m.heap.toBytes hr hs hh

/-! Host-call access to a translated range. -/

/-- The reference `readBytes`: up to `n` bytes at a location. -/
def readBytes (ro : PBuf) (m : FMem) (l : Loc) (n : Nat) : ByteArray :=
  match l.region with
  | .rodata => ro.slice l.off n
  | .stack => m.stack.slice l.off n
  | .heap => m.heap.slice l.off n
  | .unmapped => ByteArray.empty.extract l.off (l.off + n)
  | .input i =>
    match m.input[i]? with
    | some r => r.data.slice l.off n
    | none => ByteArray.empty.extract l.off (l.off + n)

theorem readBytes_refines (ro : PBuf) (m : FMem) (l : Loc) (n : Nat) :
    m.readBytes ro l n = ((m.toMemory ro).bytes l.region).extract l.off (l.off + n) := by
  cases l with
  | mk region off =>
    cases region with
    | input i =>
      simp only [readBytes, Memory.bytes, input_get]
      cases m.input[i]? with
      | none => rfl
      | some r => simp only [Option.map, Option.getD, FInput.toRef, PBuf.slice_refines]
    | _ => simp only [readBytes, Memory.bytes, toMemory, PBuf.slice_refines]

/-- The reference `writeBytes`: overwrite at a location. -/
def writeBytes : FMem → Loc → ByteArray → FMem
  | ⟨stack, heap, input, delta⟩, l, b =>
    match l.region with
    | .unmapped | .rodata => ⟨stack, heap, input, delta⟩
    | .stack => ⟨stack.blit l.off b, heap, input, delta⟩
    | .heap => ⟨stack, heap.blit l.off b, input, delta⟩
    | .input i => ⟨stack, heap, input.modify i fun x => { x with data := x.data.blit l.off b }, delta⟩

theorem writeBytes_refines (ro : PBuf) (m : FMem) (l : Loc) (b : ByteArray) :
    (m.writeBytes l b).toMemory ro =
      (m.toMemory ro).setBytes l.region
        (b.copySlice 0 ((m.toMemory ro).bytes l.region) l.off b.size) := by
  cases m with
  | mk stack heap input delta =>
    cases l with
    | mk region off =>
      cases region with
      | input i =>
        simp only [writeBytes, toMemory, Memory.setBytes, Memory.bytes]
        congr 1
        apply modify_toRef
        intro r hr
        simp only [Array.getElem?_map, hr, Option.map, Option.getD, FInput.toRef,
          PBuf.blit_refines]
      | _ => simp only [writeBytes, toMemory, Memory.setBytes, Memory.bytes, PBuf.blit_refines]

/-- Host address of a translated location, up to a multiple of 16. -/
def hostAddr (m : FMem) (l : Loc) : Nat :=
  match l.region with
  | .input i => ((m.input[i]?.map (·.hostBase)).getD 0) + l.off
  | _ => l.off

theorem hostAddr_refines (ro : PBuf) (m : FMem) (l : Loc) :
    m.hostAddr l = (m.toMemory ro).hostAddr l := by
  cases l with
  | mk region off =>
    cases region with
    | input i =>
      simp only [hostAddr, Memory.hostAddr, input_get]
      cases m.input[i]? <;> rfl
    | _ => rfl

end FMem

/-- Complete fast VM state: registers, program counter, call frames, the
three mutable paged regions and the compute meter. -/
structure FVm where
  reg : Vector U64 16
  pc : Nat
  frames : List Frame
  mem : FMem
  cu : Nat
  deriving DecidableEq

/-- Projection onto the reference state, given the shared read-only image. -/
def FVm.toRef (ro : PBuf) (s : FVm) : VmState :=
  { reg := s.reg, pc := s.pc, frames := s.frames, mem := s.mem.toMemory ro, cu := s.cu }

/-- A reference program together with the paged image holding its text. -/
structure FProg where
  p : Program
  image : PBuf
  textAt : Nat
  textCnt : Nat

/-- Instruction word `pc`, read from the image in one page operation. -/
def FProg.fetch (fp : FProg) (pc : Nat) : Option U64 :=
  if pc < fp.textCnt then some (UInt64.ofNat (fp.image.load (fp.textAt + 8 * pc) 8)) else none

/-- The paged image agrees with the reference instruction array. This is a
proof obligation for each concrete program, never an assumption. -/
structure FProg.Linked (fp : FProg) : Prop where
  fetch : ∀ pc, fp.p.text[pc]? = fp.fetch pc
  size : fp.p.text.size = fp.textCnt

inductive FStep where
  | next (s : FVm)
  | syscall (key : U32) (s : FVm)
  | exit (s : FVm)
  | fault (f : Fault) (s : FVm)

def FStep.toRef (ro : PBuf) : FStep → StepResult
  | .next s => .next (s.toRef ro)
  | .syscall k s => .syscall k (s.toRef ro)
  | .exit s => .exit (s.toRef ro)
  | .fault f s => .fault f (s.toRef ro)

/-- The memoryless reference machine on which register and control-flow
instructions are executed by the unmodified reference `Svm.exec`. -/
def shadow (reg : Vector U64 16) (pc : Nat) (frames : List Frame) : Machine :=
  { reg, pc, frames, mem := Memory.empty }

/-- Reattach the paged memory and the meter to a reference result computed
on the shadow machine. A fault keeps the complete pre-instruction state. -/
def ofCtl (mem : FMem) (cu : Nat) (before : FVm) : ExecResult → FStep
  | .next m => .next ⟨m.reg, m.pc, m.frames, mem, cu⟩
  | .syscall k m => .syscall k ⟨m.reg, m.pc, m.frames, mem, cu⟩
  | .exit m => .exit ⟨m.reg, m.pc, m.frames, mem, cu⟩
  | .fault f => .fault f before

private theorem ofCtl_refines (ro : PBuf) (reg : Vector U64 16) (pc : Nat)
    (frames : List Frame) (mem : FMem) (cu : Nat) (r : ExecResult) :
    (ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩ r).toRef ro =
      (ThusCompact.replaceMemory (mem.toMemory ro) r).withCu
        ⟨reg, pc, frames, mem.toMemory ro⟩ cu := by
  cases r <;> rfl

/-! The three instructions that consult the instruction array get the
reference code with the array replaced by its two observations: the word
after an `lddw`, and the text length. -/

def lddwRef (w2 : Option U64) (m : Machine) (d : Reg) (lo : U32) : ExecResult :=
  match w2 with
  | none => .fault .executionOverrun
  | some w2 =>
    .next ((m.setReg d (zx32 lo ||| (zx32 (RawInstr.ofWord w2).imm <<< 32))).advance 2)

theorem lddwRef_eq (p : Program) (m : Machine) (d : Reg) (lo : U32) :
    lddwRef p.text[m.pc + 1]? m d lo = Svm.exec p m (.lddw d lo) := rfl

def callRef (p : Program) (n : Nat) (m : Machine) (src : Reg) (imm : U32) : ExecResult :=
  if p.version.staticSyscalls then
    if src.val = 0 then
      if p.isSyscall imm then .syscall imm m.advance else .fault .unsupportedInstruction
    else if src.val = 1 then
      let target : Int := (m.pc : Int) + imm.toInt32.toInt + 1
      if target < 0 ∨ target ≥ (n : Int) then .fault .unsupportedInstruction
      else
        match pushFrame p m with
        | .ok m' => .next (m'.setPc target.toNat)
        | .error f => .fault f
    else .fault .unsupportedInstruction
  else if p.isSyscall imm then .syscall imm m.advance
  else if imm = entrypointKey then
    match pushFrame p m with
    | .ok m' => .next (m'.setPc p.entryPc)
    | .error f => .fault f
  else
    let target := (pchashInverse imm).toNat
    if target ≥ n ∨ !p.isCalldest target then .fault .unsupportedInstruction
    else
      match pushFrame p m with
      | .ok m' => .next (m'.setPc target)
      | .error f => .fault f

theorem callRef_eq (p : Program) (m : Machine) (src : Reg) (imm : U32) :
    callRef p p.text.size m src imm = Svm.exec p m (.call src imm) := rfl

def callxRef (p : Program) (n : Nat) (m : Machine) (d src : Reg) (imm : U32) : ExecResult :=
  match pushFrame p m with
  | .error f => .fault f
  | .ok m' =>
    let vaddr :=
      if p.version.callxUsesSrcReg then m.getReg src
      else if p.version.callxUsesDstReg then m'.getReg d
      else m'.getReg ⟨imm.toNat % 16, Nat.mod_lt _ (by decide)⟩
    let region := (vaddr >>> 32).toNat
    let target := ((vaddr &&& 0xffffffff) - UInt64.ofNat p.textOff).toNat / 8
    if region ≠ 1 ∨ target ≥ n then .fault .callOutsideTextSegment
    else .next (m'.setPc target)

theorem callxRef_eq (p : Program) (m : Machine) (d src : Reg) (imm : U32) :
    callxRef p p.text.size m d src imm = Svm.exec p m (.callx d src imm) := rfl

def operand (reg : Vector U64 16) : Operand → U64
  | .reg r => reg[r.val]'r.isLt
  | .imm i => sx32 i

/-- Execute one decoded instruction with `cu` units left after charging. -/
def execFast (fp : FProg) (reg : Vector U64 16) (pc : Nat) (frames : List Frame)
    (mem : FMem) (cu : Nat) : Instr → FStep
  | .load sz d src off =>
    let addr := reg[src.val]'src.isLt + sx16 off
    match mem.translate fp.image fp.p.memCfg addr sz.bytes false with
    | none => .fault (.accessViolation addr sz.bytes false) ⟨reg, pc, frames, mem, cu⟩
    | some l =>
      .next ⟨reg.set d.val (mem.load fp.image l sz.bytes) d.isLt, pc + 1, frames, mem, cu⟩
  | .store sz d off src =>
    let addr := reg[d.val]'d.isLt + sx16 off
    let grown := mem.grow fp.image fp.p.memCfg addr sz.bytes
    match grown.translate fp.image fp.p.memCfg addr sz.bytes true with
    | none => .fault (.accessViolation addr sz.bytes true) ⟨reg, pc, frames, mem, cu⟩
    | some l => .next ⟨reg, pc + 1, frames, grown.store l sz.bytes (operand reg src), cu⟩
  | .lddw d lo =>
    ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩
      (lddwRef (fp.fetch (pc + 1)) (shadow reg pc frames) d lo)
  | .call src imm =>
    ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩
      (callRef fp.p fp.textCnt (shadow reg pc frames) src imm)
  | .callx d src imm =>
    ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩
      (callxRef fp.p fp.textCnt (shadow reg pc frames) d src imm)
  | i => ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩ (Svm.exec fp.p (shadow reg pc frames) i)

private theorem ctl_refines (fp : FProg) (reg : Vector U64 16) (pc : Nat)
    (frames : List Frame) (mem : FMem) (cu : Nat) (i : Instr) (r : ExecResult)
    (control : ThusCompact.touchesMemory i = false)
    (hr : r = Svm.exec fp.p (shadow reg pc frames) i) :
    (ofCtl mem cu ⟨reg, pc, frames, mem, cu⟩ r).toRef fp.image =
      (Svm.exec fp.p ⟨reg, pc, frames, mem.toMemory fp.image⟩ i).withCu
        ⟨reg, pc, frames, mem.toMemory fp.image⟩ cu := by
  rw [ofCtl_refines, hr, ← ThusCompact.control_memory fp.p (shadow reg pc frames)
    (mem.toMemory fp.image) i control]
  rfl

theorem execFast_refines (fp : FProg) (link : fp.Linked) (reg : Vector U64 16) (pc : Nat)
    (frames : List Frame) (mem : FMem) (cu : Nat) (i : Instr) :
    (execFast fp reg pc frames mem cu i).toRef fp.image =
      (Svm.exec fp.p ⟨reg, pc, frames, mem.toMemory fp.image⟩ i).withCu
        ⟨reg, pc, frames, mem.toMemory fp.image⟩ cu := by
  cases i with
  | load sz d src off =>
    simp only [execFast, Svm.exec, Machine.getReg, ← FMem.translate_refines,
      ← FMem.load_refines]
    cases mem.translate fp.image fp.p.memCfg (reg[src.val] + sx16 off) sz.bytes false <;> rfl
  | store sz d off src =>
    have hop : src.sx ⟨reg, pc, frames, mem.toMemory fp.image⟩ = operand reg src := by
      cases src <;> rfl
    simp only [execFast, Svm.exec, Machine.getReg, hop, ← FMem.grow_refines,
      ← FMem.translate_refines, ← FMem.store_refines]
    cases (mem.grow fp.image fp.p.memCfg (reg[d.val] + sx16 off) sz.bytes).translate fp.image
      fp.p.memCfg (reg[d.val] + sx16 off) sz.bytes true <;> rfl
  | lddw d lo =>
    exact ctl_refines fp reg pc frames mem cu (.lddw d lo) _ rfl
      (by rw [← lddwRef_eq, ← link.fetch]; rfl)
  | call src imm =>
    exact ctl_refines fp reg pc frames mem cu (.call src imm) _ rfl
      (by rw [← callRef_eq, link.size])
  | callx d src imm =>
    exact ctl_refines fp reg pc frames mem cu (.callx d src imm) _ rfl
      (by rw [← callxRef_eq, link.size])
  | alu w op d src => exact ctl_refines fp reg pc frames mem cu (.alu w op d src) _ rfl rfl
  | neg w d => exact ctl_refines fp reg pc frames mem cu (.neg w d) _ rfl rfl
  | pqr w op d src => exact ctl_refines fp reg pc frames mem cu (.pqr w op d src) _ rfl rfl
  | hor64 d imm => exact ctl_refines fp reg pc frames mem cu (.hor64 d imm) _ rfl rfl
  | endian big d bits => exact ctl_refines fp reg pc frames mem cu (.endian big d bits) _ rfl rfl
  | ja off => exact ctl_refines fp reg pc frames mem cu (.ja off) _ rfl rfl
  | jmp w c d src off => exact ctl_refines fp reg pc frames mem cu (.jmp w c d src off) _ rfl rfl
  | exit => exact ctl_refines fp reg pc frames mem cu .exit _ rfl rfl

/-- One interpreter step: charge, fetch from the paged image, decode with
the reference decoder, execute. -/
def stepFast (fp : FProg) : FVm → FStep
  | ⟨reg, pc, frames, mem, cu⟩ =>
    match cu with
    | 0 => .fault .exceededMaxInstructions ⟨reg, pc, frames, mem, 0⟩
    | cu' + 1 =>
      match fp.fetch pc with
      | none => .fault .executionOverrun ⟨reg, pc, frames, mem, cu'⟩
      | some w =>
        match decode fp.p.version (RawInstr.ofWord w) with
        | none => .fault .unsupportedInstruction ⟨reg, pc, frames, mem, cu'⟩
        | some i => execFast fp reg pc frames mem cu' i

/-- Every fast step is the complete reference step, including exhausted
meter, overrun, invalid decode, faults, exit and syscall dispatch. -/
theorem stepFast_refines (fp : FProg) (link : fp.Linked) (s : FVm) :
    (stepFast fp s).toRef fp.image = Svm.step fp.p (s.toRef fp.image) := by
  cases s with
  | mk reg pc frames mem cu =>
    cases cu with
    | zero => rfl
    | succ cu =>
      have hf : fp.p.text[pc]? = fp.fetch pc := link.fetch pc
      cases hw : fp.fetch pc with
      | none =>
        rw [hw] at hf
        simp only [stepFast, Svm.step, FVm.toRef, hw, hf]
        rfl
      | some w =>
        rw [hw] at hf
        cases hd : decode fp.p.version (RawInstr.ofWord w) with
        | none =>
          simp only [stepFast, Svm.step, FVm.toRef, hw, hf, hd]
          rfl
        | some i =>
          simp only [stepFast, Svm.step, FVm.toRef, hw, hf, hd]
          exact execFast_refines fp link reg pc frames mem cu i

/-! ### Bounded execution in slices

A host call is given by a partial handler that returns only a status and a
VM state. `none` means "not handled here": the slice then has no result,
so an unsupported host call can never be skipped. A handled call is tied
to the reference handler by the hypothesis of `runSliceRO_sound`, which
also fixes that the host environment is returned unchanged. -/

abbrev ROHandler := U32 → FVm → Option (Completion Fault × FVm)

inductive ROSeg where
  | more (s : FVm)
  | done (status : Completion Fault) (s : FVm)
  deriving DecidableEq

def ROSeg.toRef {σ : Type} (ro : PBuf) (env : σ) : ROSeg → ThusKernelSlice.Segment σ
  | .more s => .more (s.toRef ro) env
  | .done status s => .done ⟨status, s.toRef ro, env⟩

/-- The reference meter clamp after a host call. -/
def clampCu : FVm → Nat → FVm
  | ⟨reg, pc, frames, mem, cu⟩, limit => ⟨reg, pc, frames, mem, min cu limit⟩

def runSliceRO (fp : FProg) (host : ROHandler) : Nat → FVm → Option ROSeg
  | 0, s => some (.more s)
  | fuel + 1, s =>
    match stepFast fp s with
    | .next s' => runSliceRO fp host fuel s'
    | .exit s' => some (.done (.ok ()) s')
    | .fault f s' => some (.done (.fail f) s')
    | .syscall key s' =>
      match host key s' with
      | none => none
      | some (status, vm) =>
        match status with
        | .ok () => runSliceRO fp host fuel (clampCu vm s'.cu)
        | .error e => some (.done (.error e) (clampCu vm s'.cu))

/-- A checked fast slice is the reference slice, as an equality of the whole
segment result: complete VM state, status and host environment. -/
theorem runSliceRO_sound {σ : Type} (fp : FProg) (link : fp.Linked)
    (h : SyscallHandler σ) (env : σ) (host : ROHandler)
    (sound : ∀ key s status s', host key s = some (status, s') →
      h key (s.toRef fp.image) env = ⟨status, s'.toRef fp.image, env⟩)
    (n : Nat) (s : FVm) (r : ROSeg) (checked : runSliceRO fp host n s = some r) :
    ThusKernelSlice.runSlice fp.p h n (s.toRef fp.image) env = r.toRef fp.image env := by
  induction n generalizing s with
  | zero =>
    cases checked
    rfl
  | succ n ih =>
    have hr := stepFast_refines fp link s
    cases hs : stepFast fp s with
    | next s' =>
      rw [hs] at hr
      simp only [runSliceRO, hs] at checked
      simpa only [ThusKernelSlice.runSlice, ← hr, FStep.toRef] using ih s' checked
    | exit s' =>
      rw [hs] at hr
      simp only [runSliceRO, hs, Option.some.injEq] at checked
      subst checked
      simp only [ThusKernelSlice.runSlice, ← hr, FStep.toRef]
      rfl
    | fault f s' =>
      rw [hs] at hr
      simp only [runSliceRO, hs, Option.some.injEq] at checked
      subst checked
      simp only [ThusKernelSlice.runSlice, ← hr, FStep.toRef]
      rfl
    | syscall key s' =>
      rw [hs] at hr
      simp only [runSliceRO, hs] at checked
      cases hh : host key s' with
      | none =>
        simp only [hh] at checked
        cases checked
      | some result =>
        cases result with
        | mk status vm =>
          simp only [hh] at checked
          have href := sound key s' status vm hh
          have clamp : (clampCu vm s'.cu).toRef fp.image =
              { vm.toRef fp.image with
                cu := min (vm.toRef fp.image).cu (s'.toRef fp.image).cu } := by
            cases vm
            rfl
          cases status with
          | ok u =>
            cases u
            have := ih (clampCu vm s'.cu) checked
            simp only [ThusKernelSlice.runSlice, ← hr, FStep.toRef, href]
            rw [← clamp]
            exact this
          | error e =>
            simp only [Option.some.injEq] at checked
            subst checked
            simp only [ThusKernelSlice.runSlice, ← hr, FStep.toRef, href]
            rw [← clamp]
            rfl

/-- Continue the reference run from a checked intermediate state. -/
theorem resume_fast {σ : Type} (fp : FProg) (link : fp.Linked)
    (h : SyscallHandler σ) (env : σ) (host : ROHandler)
    (sound : ∀ key s status s', host key s = some (status, s') →
      h key (s.toRef fp.image) env = ⟨status, s'.toRef fp.image, env⟩)
    (n remaining : Nat) (s next : FVm)
    (checked : runSliceRO fp host n s = some (.more next)) :
    runFuel fp.p h (n + remaining) (s.toRef fp.image) env =
      runFuel fp.p h remaining (next.toRef fp.image) env :=
  ThusKernelSlice.resume_checked fp.p h n remaining _ _ env env
    (runSliceRO_sound fp link h env host sound n s _ checked)

/-- Conclude the reference run from a checked terminal slice. -/
theorem done_fast {σ : Type} (fp : FProg) (link : fp.Linked)
    (h : SyscallHandler σ) (env : σ) (host : ROHandler)
    (sound : ∀ key s status s', host key s = some (status, s') →
      h key (s.toRef fp.image) env = ⟨status, s'.toRef fp.image, env⟩)
    (n remaining : Nat) (s final : FVm) (status : Completion Fault)
    (checked : runSliceRO fp host n s = some (.done status final)) :
    runFuel fp.p h (n + remaining) (s.toRef fp.image) env =
      ⟨status, final.toRef fp.image, env⟩ :=
  ThusKernelSlice.done_checked fp.p h n remaining _ env _
    (runSliceRO_sound fp link h env host sound n s _ checked)

end ThusFast
