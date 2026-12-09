import ThusStakeKernelModel
import ThusKernelSlice
import ThusKernelEntry

/-! The exact first three instructions of the captured Stake image.
Prove the state updates for symbolic memory and syscall environment, then
instantiate the instruction fetches from independently kernel-checked words.
No memory access, syscall, or call-frame change is hidden by a projection.
This is a full-state prefix equality, not a proof of the remaining trace. -/
namespace ThusStakeKernel
open Svm ThusKernelSlice

private def writeReg (s : VmState) (d : Reg) (v : UInt64) (cu : Nat) : VmState :=
  { (s.toMachine.setReg d v).advance with cu := cu }

def entryAfterOne (s : VmState) : VmState :=
  writeReg s 2 (s.getReg 1) 199999

def entryAfterTwo (s : VmState) : VmState :=
  let t := entryAfterOne s
  writeReg t 1 (t.getReg 10) 199998

def entryAfterThree (s : VmState) : VmState :=
  let t := entryAfterTwo s
  writeReg t 1 (t.getReg 1 + sx32 0xffffffc0) 199997

private theorem decodedStep (p : Program) (s : VmState) (cu : Nat)
    (w : UInt64) (i : Instr)
    (meter : s.cu = cu + 1) (word : p.text[s.pc]? = some w)
    (decoded : decode p.version (RawInstr.ofWord w) = some i) :
    step p s = (exec p s.toMachine i).withCu s.toMachine cu := by
  simp only [step, meter, word, decoded]

private theorem moveStep (p : Program) (s : VmState) (cu : Nat)
    (w : UInt64) (d src : Reg)
    (meter : s.cu = cu + 1) (word : p.text[s.pc]? = some w)
    (decoded : decode p.version (RawInstr.ofWord w) = some (.alu .w64 .mov d (.reg src))) :
    step p s = .next (writeReg s d (s.getReg src) cu) :=
  calc
    step p s = (exec p s.toMachine (.alu .w64 .mov d (.reg src))).withCu s.toMachine cu :=
      decodedStep p s cu w _ meter word decoded
    _ = .next (writeReg s d (s.getReg src) cu) := rfl

private theorem addStep (p : Program) (s : VmState) (cu : Nat)
    (w : UInt64) (d : Reg) (imm : UInt32)
    (meter : s.cu = cu + 1) (word : p.text[s.pc]? = some w)
    (decoded : decode p.version (RawInstr.ofWord w) = some (.alu .w64 .add d (.imm imm))) :
    step p s = .next (writeReg s d (s.getReg d + sx32 imm) cu) :=
  calc
    step p s = (exec p s.toMachine (.alu .w64 .add d (.imm imm))).withCu s.toMachine cu :=
      decodedStep p s cu w _ meter word decoded
    _ = .next (writeReg s d (s.getReg d + sx32 imm) cu) := rfl

private theorem decodeFirst :
    decode .v0 (RawInstr.ofWord 0x12bf) = some (.alu .w64 .mov 2 (.reg 1)) := by
  decide +kernel

private theorem decodeSecond :
    decode .v0 (RawInstr.ofWord 0xa1bf) = some (.alu .w64 .mov 1 (.reg 10)) := by
  decide +kernel

private theorem decodeThird :
    decode .v0 (RawInstr.ofWord 0xffffffc000000107) = some (.alu .w64 .add 1 (.imm 0xffffffc0)) := by
  decide +kernel

/-- Prove the three-step transition for arbitrary program and state subject
to the exact fetch/version/meter facts. No concrete large buffer is reduced
during the structural proof. -/
theorem prefixSteps {σ : Type} (p : Program) (h : SyscallHandler σ)
    (s : VmState) (env : σ)
    (version : p.version = .v0) (pc : s.pc = 9776) (meter : s.cu = 200000)
    (w0 : p.text[9776]? = some 0x12bf)
    (w1 : p.text[9777]? = some 0xa1bf)
    (w2 : p.text[9778]? = some 0xffffffc000000107) :
    runSlice p h 3 s env = .more (entryAfterThree s) env := by
  have h0 : step p s = .next (entryAfterOne s) :=
    moveStep p s 199999 0x12bf 2 1 meter
      (by simpa only [pc] using w0) (by simpa only [version] using decodeFirst)
  have pc1 : (entryAfterOne s).pc = 9777 := by
    change s.pc + 1 = 9777
    rw [pc]
  have pc2 : (entryAfterTwo s).pc = 9778 := by
    change (s.pc + 1) + 1 = 9778
    rw [pc]
  have h1 : step p (entryAfterOne s) = .next (entryAfterTwo s) :=
    moveStep p (entryAfterOne s) 199998 0xa1bf 1 10 rfl
      (by simpa only [pc1] using w1) (by simpa only [version] using decodeSecond)
  have h2 : step p (entryAfterTwo s) = .next (entryAfterThree s) :=
    addStep p (entryAfterTwo s) 199997 0xffffffc000000107 1 0xffffffc0 rfl
      (by simpa only [pc2] using w2) (by simpa only [version] using decodeThird)
  simp only [runSlice, h0, h1, h2]

/-- The actual loaded Stake program, not a separately written three-word
program. The proof holds for the full initial VM state, arbitrary memory,
and any syscall handler/environment. The first three words are checked
in the kernel against the complete linked text. -/
theorem linked_entry_prefix {σ : Type} (h : SyscallHandler σ)
    (s : VmState) (env : σ) (pc : s.pc = 9776) (meter : s.cu = 200000) :
    runSlice linkedProgram h 3 s env = .more (entryAfterThree s) env :=
  prefixSteps linkedProgram h s env rfl pc meter
    kernel_entry_word kernel_entry_word_9777 kernel_entry_word_9778

/-- Instantiation at the reference model's actual initialization function.
The memory and syscall context remain complete, arbitrary values. -/
theorem initial_entry_checkpoint {σ : Type} (h : SyscallHandler σ)
    (mem : Memory) (r2 : UInt64) (env : σ) :
    runSlice linkedProgram h 3 (linkedProgram.initState 200000 mem r2) env =
      .more (entryAfterThree (linkedProgram.initState 200000 mem r2)) env :=
  linked_entry_prefix h _ env rfl rfl

/-- Explicit evidence that the full checkpoint has unchanged memory and
call stack, and the expected instruction and meter advance. -/
theorem entry_checkpoint_shape (s : VmState) :
    (entryAfterThree s).mem = s.mem ∧
    (entryAfterThree s).frames = s.frames ∧
    (entryAfterThree s).pc = s.pc + 3 ∧
    (entryAfterThree s).cu = 199997 := by
  exact ⟨rfl, rfl, rfl, rfl⟩

/-- The reference execution may resume at the proved state without
re-evaluating the prefix. All remaining execution remains to be proved. -/
theorem resume_entry_checkpoint {σ : Type} (h : SyscallHandler σ)
    (mem : Memory) (r2 : UInt64) (env : σ) (remaining : Nat) :
    runFuel linkedProgram h (3 + remaining) (linkedProgram.initState 200000 mem r2) env =
      runFuel linkedProgram h remaining
        (entryAfterThree (linkedProgram.initState 200000 mem r2)) env :=
  resume_checked linkedProgram h 3 remaining _ _ env env
    (initial_entry_checkpoint h mem r2 env)

end ThusStakeKernel
