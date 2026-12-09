import ThusFlatAccess

/-! Compact instruction dispatch. Reuse the pinned reference register and
control-flow semantics on a memoryless shadow for non-memory instructions.
Prove that reinstating the entire compact memory projection gives exactly
the reference result, including syscall dispatch, exit, faults, frames and
meter. Memory accesses use the already proved compact access module.
This is a candidate for a single-step refinement, not a syscall handler,
full instruction trace, or change to Lean's trusted kernel. -/
namespace ThusCompact
open Svm

def touchesMemory : Instr → Bool
  | .load .. | .store .. => true
  | _ => false

def replaceMemory (mem : Memory) : ExecResult → ExecResult
  | .next m => .next (m.setMem mem)
  | .syscall k m => .syscall k (m.setMem mem)
  | .exit m => .exit (m.setMem mem)
  | .fault f => .fault f

private theorem getReg_memory (m : Machine) (mem : Memory) (r : Reg) :
    (m.setMem mem).getReg r = m.getReg r := rfl
private theorem pc_memory (m : Machine) (mem : Memory) :
    (m.setMem mem).pc = m.pc := rfl
private theorem frames_memory (m : Machine) (mem : Memory) :
    (m.setMem mem).frames = m.frames := rfl
private theorem sx_memory (m : Machine) (mem : Memory) (o : Operand) :
    o.sx (m.setMem mem) = o.sx m := by cases o <;> rfl
private theorem zx_memory (m : Machine) (mem : Memory) (o : Operand) :
    o.zx (m.setMem mem) = o.zx m := by cases o <;> rfl
private theorem setReg_memory (m : Machine) (mem : Memory) (r : Reg) (v : U64) :
    (m.setMem mem).setReg r v = (m.setReg r v).setMem mem := rfl
private theorem setPc_memory (m : Machine) (mem : Memory) (pc : Nat) :
    (m.setMem mem).setPc pc = (m.setPc pc).setMem mem := rfl
private theorem advance_memory (m : Machine) (mem : Memory) (n : Nat) :
    (m.setMem mem).advance n = (m.advance n).setMem mem := rfl
private theorem setFrames_memory (m : Machine) (mem : Memory) (frames : List Frame) :
    (m.setMem mem).setFrames frames = (m.setFrames frames).setMem mem := rfl

/-- Distribute restoration over a symbolic control-flow condition.
Use this before reducing the result constructor, rather than trying to
split an opaque match on the selected ExecResult. -/
private theorem replaceMemory_ite (mem : Memory) (c : Prop) [Decidable c]
    (a b : ExecResult) :
    replaceMemory mem (if c then a else b) =
      if c then replaceMemory mem a else replaceMemory mem b := by
  by_cases h : c
  · simp only [ite_eq_left h]
  · simp only [ite_eq_right h]

theorem pushFrame_memory (p : Program) (m : Machine) (mem : Memory) :
    pushFrame p (m.setMem mem) = (pushFrame p m).map (fun m' => m'.setMem mem) := by
  -- Change the whole goal by definitional equality, including its
  -- Decidable instances. Rewriting the frames projection in isolation
  -- can leave the instance attached to the original proposition.
  let frame : Frame :=
    { r6 := m.getReg 6, r7 := m.getReg 7, r8 := m.getReg 8, r9 := m.getReg 9,
      r10 := m.getReg 10, pc := m.pc }
  let next := (m.setFrames (frame :: m.frames)).setReg 10
    (m.getReg 10 + UInt64.ofNat p.stackBump)
  change
    (if m.frames.length + 1 ≥ maxCallDepth then
       (Except.error Fault.callDepthExceeded : Except Fault Machine)
     else Except.ok (next.setMem mem)) =
      (if m.frames.length + 1 ≥ maxCallDepth then
         (Except.error Fault.callDepthExceeded : Except Fault Machine)
       else Except.ok next).map (fun m' => m'.setMem mem)
  by_cases h : m.frames.length + 1 ≥ maxCallDepth
  · simp only [ite_eq_left h, Except.map] <;> rfl
  · simp only [ite_eq_right h, Except.map] <;> rfl

/-- A frame push followed by an internal call target, used only to
factor the symbolic proof. -/
private def callTarget (p : Program) (m : Machine) (target : Nat) : ExecResult :=
  match pushFrame p m with
  | .ok m' => .next (m'.setPc target)
  | .error f => .fault f

private theorem callTarget_memory (p : Program) (m : Machine) (mem : Memory)
    (target : Nat) :
    callTarget p (m.setMem mem) target =
      replaceMemory mem (callTarget p m target) := by
  simp only [callTarget, pushFrame_memory]
  cases hf : pushFrame p m <;> rfl

/-- Compose two already proved branch equalities without simplifying
the condition or either unselected branch. -/
private theorem ite_memory (mem : Memory) (c : Prop) [Decidable c]
    (a a' b b' : ExecResult)
    (ha : a' = replaceMemory mem a) (hb : b' = replaceMemory mem b) :
    (if c then a' else b') = replaceMemory mem (if c then a else b) := by
  rw [ha, hb, replaceMemory_ite]

/-- Abstract all guards and targets before proving the direct-call
decision tree. In particular, do not reduce the entrypoint hash or
inverse PC hash while constructing the refinement proof. This helper
is not part of the executable compact stepper. -/
private def directCallTree (p : Program) (m : Machine) (imm : U32)
    (static zero one syscall badRel entry badHash : Prop)
    [Decidable static] [Decidable zero] [Decidable one] [Decidable syscall]
    [Decidable badRel] [Decidable entry] [Decidable badHash]
    (relTarget hashTarget : Nat) : ExecResult :=
  if static then
    if zero then
      if syscall then .syscall imm m.advance else .fault .unsupportedInstruction
    else if one then
      if badRel then .fault .unsupportedInstruction
      else callTarget p m relTarget
    else .fault .unsupportedInstruction
  else if syscall then .syscall imm m.advance
  else if entry then callTarget p m p.entryPc
  else if badHash then .fault .unsupportedInstruction
  else callTarget p m hashTarget

private theorem directCallTree_memory (p : Program) (m : Machine) (mem : Memory)
    (imm : U32) (static zero one syscall badRel entry badHash : Prop)
    [Decidable static] [Decidable zero] [Decidable one] [Decidable syscall]
    [Decidable badRel] [Decidable entry] [Decidable badHash]
    (relTarget hashTarget : Nat) :
    directCallTree p (m.setMem mem) imm static zero one syscall badRel entry
        badHash relTarget hashTarget =
      replaceMemory mem
        (directCallTree p m imm static zero one syscall badRel entry
          badHash relTarget hashTarget) := by
  unfold directCallTree
  apply ite_memory
  · apply ite_memory
    · apply ite_memory
      · rfl
      · rfl
    · apply ite_memory
      · apply ite_memory
        · rfl
        · exact callTarget_memory p m mem relTarget
      · rfl
  · apply ite_memory
    · rfl
    · apply ite_memory
      · exact callTarget_memory p m mem p.entryPc
      · apply ite_memory
        · rfl
        · exact callTarget_memory p m mem hashTarget

set_option maxRecDepth 8192 in
/-- Instantiate the abstract decision-tree proof with the exact guards
and targets from the pinned reference instruction semantics. -/
private theorem directCall_memory (p : Program) (m : Machine) (mem : Memory)
    (src : Reg) (imm : U32) :
    Svm.exec p (m.setMem mem) (.call src imm) =
      replaceMemory mem (Svm.exec p m (.call src imm)) := by
  let rel : Int := (m.pc : Int) + imm.toInt32.toInt + 1
  let hashed : Nat := (pchashInverse imm).toNat
  simp only [Svm.exec, pc_memory]
  exact directCallTree_memory p m mem imm
    (p.version.staticSyscalls = true) (src.val = 0) (src.val = 1)
    (p.isSyscall imm = true) (rel < 0 ∨ rel ≥ (p.text.size : Int))
    (imm = entrypointKey) (hashed ≥ p.text.size ∨ !p.isCalldest hashed)
    rel.toNat hashed

set_option maxRecDepth 8192 in
private theorem indirectCall_memory (p : Program) (m : Machine) (mem : Memory)
    (d src : Reg) (imm : U32) :
    Svm.exec p (m.setMem mem) (.callx d src imm) =
      replaceMemory mem (Svm.exec p m (.callx d src imm)) := by
  simp only [Svm.exec, pushFrame_memory, getReg_memory]
  cases hf : pushFrame p m <;>
    simp only [Except.map, getReg_memory, setPc_memory, replaceMemory_ite] <;> rfl

set_option maxRecDepth 8192 in
/-- All decoded non-memory instructions are independent of their backing
memory, including the complete state returned on a syscall dispatch.
The hypothesis is a classification of the instruction, not a native
execution assumption. Load/store have separate proved implementations. -/
theorem control_memory (p : Program) (m : Machine) (mem : Memory) (i : Instr)
    (control : touchesMemory i = false) :
    Svm.exec p (m.setMem mem) i = replaceMemory mem (Svm.exec p m i) := by
  cases i with
  | alu w op d src =>
    simp only [Svm.exec, getReg_memory, sx_memory]
    cases aluEval p.version w op src.isImm (m.getReg d) (src.sx m) <;> rfl
  | neg w d => rfl
  | pqr w op d src =>
    simp only [Svm.exec, getReg_memory, sx_memory, zx_memory]
    cases pqrEval w op (m.getReg d) (src.sx m) (src.zx m) <;> rfl
  | hor64 d imm => rfl
  | lddw d lo =>
    simp only [Svm.exec, pc_memory]
    cases p.text[m.pc+1]? <;> rfl
  | endian big d bits =>
    simp only [Svm.exec, getReg_memory]
    cases endianEval big bits (m.getReg d) <;> rfl
  | load sz d src off => cases control
  | store sz d off src => cases control
  | ja off => rfl
  | jmp w c d src off =>
    cases w <;> simp only [Svm.exec, getReg_memory, sx_memory, pc_memory] <;>
      split <;> rfl
  | call src imm => exact directCall_memory p m mem src imm
  | callx d src imm => exact indirectCall_memory p m mem d src imm
  | exit =>
    simp only [Svm.exec, frames_memory]
    cases m.frames <;> rfl

inductive FlatExec where
  | next (m : FlatMachine)
  | syscall (key : U32) (m : FlatMachine)
  | exit (m : FlatMachine)
  | fault (f : Fault)

def FlatExec.toRef : FlatExec → ExecResult
  | .next m => .next m.toMachine
  | .syscall k m => .syscall k m.toMachine
  | .exit m => .exit m.toMachine
  | .fault f => .fault f

def FlatExec.fromAccess : AccessResult → FlatExec
  | .next m => .next m
  | .fault f => .fault f

private theorem fromAccess_refines (r : AccessResult) :
    (FlatExec.fromAccess r).toRef = r.toRef := by cases r <;> rfl

private def restore (mem : FlatMemory) (m : Machine) : FlatMachine :=
  { reg := m.reg, pc := m.pc, frames := m.frames, mem }

def FlatExec.fromControl (mem : FlatMemory) : ExecResult → FlatExec
  | .next m => .next (restore mem m)
  | .syscall k m => .syscall k (restore mem m)
  | .exit m => .exit (restore mem m)
  | .fault f => .fault f

private theorem fromControl_refines (mem : FlatMemory) (r : ExecResult) :
    (FlatExec.fromControl mem r).toRef = replaceMemory mem.toMemory r := by
  cases r <;> rfl

def execControl (p : Program) (m : FlatMachine) (i : Instr) : FlatExec :=
  FlatExec.fromControl m.mem (Svm.exec p (m.toMachine.setMem Memory.empty) i)

theorem execControl_refines (p : Program) (m : FlatMachine) (i : Instr)
    (control : touchesMemory i = false) :
    (execControl p m i).toRef = Svm.exec p m.toMachine i := by
  rw [execControl, fromControl_refines, ← control_memory p
    (m.toMachine.setMem Memory.empty) m.mem.toMemory i control]
  rfl

def execFlat (p : Program) (m : FlatMachine) : Instr → FlatExec
  | .load sz d src off => FlatExec.fromAccess (execLoad p m sz d src off)
  | .store sz d off src => FlatExec.fromAccess (execStore p m sz d off src)
  | i => execControl p m i

theorem execFlat_refines (p : Program) (m : FlatMachine) (i : Instr) :
    (execFlat p m i).toRef = Svm.exec p m.toMachine i := by
  cases i <;> simp only [execFlat, fromAccess_refines]
  all_goals first
    | exact execLoad_refines p m _ _ _ _
    | exact execStore_refines p m _ _ _ _
    | exact execControl_refines p m _ rfl

inductive FlatStep where
  | next (s : FlatVmState)
  | syscall (key : U32) (s : FlatVmState)
  | exit (s : FlatVmState)
  | fault (f : Fault) (s : FlatVmState)

def FlatStep.toRef : FlatStep → StepResult
  | .next s => .next s.toRef
  | .syscall k s => .syscall k s.toRef
  | .exit s => .exit s.toRef
  | .fault f s => .fault f s.toRef

def FlatExec.withCu (r : FlatExec) (before : FlatMachine) (cu : Nat) : FlatStep :=
  match r with
  | .next m => .next ⟨m, cu⟩
  | .syscall k m => .syscall k ⟨m, cu⟩
  | .exit m => .exit ⟨m, cu⟩
  | .fault f => .fault f ⟨before, cu⟩

theorem flatWithCu_refines (r : FlatExec) (before : FlatMachine) (cu : Nat) :
    (r.withCu before cu).toRef = r.toRef.withCu before.toMachine cu := by
  cases r <;> rfl

/-- Total instruction dispatch. A host call is returned as a syscall
boundary; this function never substitutes a host result. -/
def stepFlat (p : Program) (s : FlatVmState) : FlatStep :=
  match s.cu with
  | 0 => .fault .exceededMaxInstructions s
  | cu+1 =>
    match p.text[s.machine.pc]? with
    | none => .fault .executionOverrun { s with cu }
    | some w =>
      match decode p.version (RawInstr.ofWord w) with
      | none => .fault .unsupportedInstruction { s with cu }
      | some i => (execFlat p s.machine i).withCu s.machine cu

/-- Correspondence for every reference instruction step, including
exhausted meter, overrun, invalid decode, exit and syscall dispatch. -/
theorem stepFlat_refines (p : Program) (s : FlatVmState) :
    (stepFlat p s).toRef = Svm.step p s.toRef := by
  have meter : s.toRef.cu = s.cu := rfl
  have pc : s.toRef.pc = s.machine.pc := rfl
  have machine : s.toRef.toMachine = s.machine.toMachine := rfl
  have projectedPc : s.machine.toMachine.pc = s.machine.pc := rfl
  cases hc : s.cu with
  | zero =>
    simp only [stepFlat, Svm.step, meter, hc, FlatStep.toRef]
  | succ cu =>
    cases hw : p.text[s.machine.pc]? with
    | none =>
      simp only [stepFlat, Svm.step, meter, pc, machine, projectedPc, hc, hw,
        FlatStep.toRef, FlatVmState.toRef]
    | some w =>
      cases hd : decode p.version (RawInstr.ofWord w) with
      | none =>
        simp only [stepFlat, Svm.step, meter, pc, machine, projectedPc, hc, hw, hd,
          FlatStep.toRef, FlatVmState.toRef]
      | some i =>
        simp only [stepFlat, Svm.step, meter, pc, machine, projectedPc, hc, hw, hd,
          flatWithCu_refines, execFlat_refines]

/-- Five-instruction example using the same full-size compact stack
as the access module. It exercises arithmetic, store/load and exit. -/
def mixedProgram : Program :=
  { accessProgram with
    text := #[0x00000028000000b7, 0x0000000200000007,
              0x00000000fff80a7b, 0x00000000fff8a079, 0x95] }

def mixedWitness : Bool :=
  let initial := { accessState 0x200001000 with cu := 5 }
  match stepFlat mixedProgram initial with
  | .next a =>
    match stepFlat mixedProgram a with
    | .next b =>
      match stepFlat mixedProgram b with
      | .next c =>
        match stepFlat mixedProgram c with
        | .next d =>
          match stepFlat mixedProgram d with
          | .exit e =>
            e.machine.getReg 0 == 42 && e.machine.pc == 4 && e.cu == 0 &&
            e.machine.mem.stack.size == 262144 &&
            e.machine.mem.stack.loadLE 4088 8 == 42
          | _ => false
        | _ => false
      | _ => false
    | _ => false
  | _ => false

def dispatchWitness : Bool :=
  let p : Program := { accessProgram with text := #[0x0000000700000085], isSyscall := fun k => k == 7 }
  match stepFlat p (accessState 0x200001000) with
  | .syscall k s => k == 7 && s.cu == 1 && s.machine.pc == 1 &&
      s.machine.mem.stack.size == 262144
  | _ => false

def branchWitness : Bool :=
  let p := { accessProgram with text := #[0x0000000000010005, 0x95, 0x95] }
  match stepFlat p (accessState 0x200001000) with
  | .next a =>
    match stepFlat p a with
    | .exit b => b.machine.pc == 2 && b.cu == 0
    | _ => false
  | _ => false

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem mixed_witness : mixedWitness = true := by decide +kernel

theorem dispatch_witness : dispatchWitness = true := by decide +kernel
theorem branch_witness : branchWitness = true := by decide +kernel


/-! Bounded compact execution with an explicit host interface. The
handler correspondence below is a hypothesis to be proved for the
actual host, not a certificate for any external/native execution. -/

structure FlatOutcome (σ : Type) where
  status : Completion Fault
  vm : FlatVmState
  env : σ

def FlatOutcome.toRef (o : FlatOutcome σ) : Outcome σ :=
  ⟨o.status, o.vm.toRef, o.env⟩

abbrev FlatHandler (σ : Type) := U32 → FlatVmState → σ → FlatOutcome σ

def runFlatFuel {σ : Type} (p : Program) (h : FlatHandler σ) :
    Nat → FlatVmState → σ → FlatOutcome σ
  | 0, s, env => ⟨.fail .exceededMaxInstructions, { s with cu := 0 }, env⟩
  | fuel + 1, s, env =>
    match stepFlat p s with
    | .next s' => runFlatFuel p h fuel s' env
    | .exit s' => ⟨.ok (), s', env⟩
    | .fault f s' => ⟨.fail f, s', env⟩
    | .syscall key s' =>
      let o := h key s' env
      let vm := { o.vm with cu := min o.vm.cu s'.cu }
      match o.status with
      | .ok () => runFlatFuel p h fuel vm o.env
      | .error e => ⟨.error e, vm, o.env⟩

/-- Compose total instruction refinement with an explicitly related host.
This is equality of the entire result, not a register/byte projection.
The hypothesis covers all host states, including failures and gaps.
No claim is made here that the Stake host implements this interface. -/
theorem runFlatFuel_refines {σ : Type} (p : Program) (fh : FlatHandler σ)
    (h : SyscallHandler σ)
    (host : ∀ k s env, (fh k s env).toRef = h k s.toRef env)
    (fuel : Nat) (s : FlatVmState) (env : σ) :
    (runFlatFuel p fh fuel s env).toRef = Svm.runFuel p h fuel s.toRef env := by
  induction fuel generalizing s env with
  | zero => rfl
  | succ n ih =>
    have hr := stepFlat_refines p s
    cases hs : stepFlat p s with
    | next s' =>
      rw [hs] at hr
      simpa only [runFlatFuel, Svm.runFuel, hs, ← hr, FlatStep.toRef] using ih s' env
    | exit s' =>
      rw [hs] at hr
      simp only [runFlatFuel, Svm.runFuel, hs, ← hr, FlatStep.toRef]
      rfl
    | fault f s' =>
      rw [hs] at hr
      simp only [runFlatFuel, Svm.runFuel, hs, ← hr, FlatStep.toRef]
      rfl
    | syscall k s' =>
      rw [hs] at hr
      have hh := host k s' env
      cases hc : fh k s' env with
      | mk status vm env' =>
        rw [hc] at hh
        change (⟨status, vm.toRef, env'⟩ : Outcome σ) = h k s'.toRef env at hh
        cases status with
        | ok u =>
          cases u
          -- Transport the induction hypothesis through the complete
          -- reference-state projection after the exact meter clamp.
          -- Do not rely on simp's transparency to identify the two
          -- independently elaborated record updates.
          have meterEq :
              ({vm with cu := min vm.cu s'.cu} : FlatVmState).toRef =
                {vm.toRef with cu := min vm.toRef.cu s'.toRef.cu} := rfl
          have continuationEq :=
            (ih {vm with cu := min vm.cu s'.cu} env').trans
              (congrArg (fun v => Svm.runFuel p h n v env') meterEq)
          simpa only [runFlatFuel, Svm.runFuel, hs, ← hr, FlatStep.toRef, hc, ← hh] using
            continuationEq
        | error e =>
          simp only [runFlatFuel, Svm.runFuel, hs, ← hr, FlatStep.toRef, hc, ← hh]
          rfl

def flatNoSyscalls : FlatHandler Unit :=
  fun _ s env => ⟨.fail (.syscallError .syscall), s, env⟩

theorem flatNoSyscalls_refines (k : U32) (s : FlatVmState) (env : Unit) :
    (flatNoSyscalls k s env).toRef = Svm.noSyscalls k s.toRef env := rfl

def runnerMixedWitness : Bool :=
  let o := runFlatFuel mixedProgram flatNoSyscalls 5
    { accessState 0x200001000 with cu := 5 } ()
  match o.status with
  | .ok () => o.vm.machine.getReg 0 == 42 && o.vm.cu == 0 &&
      o.vm.machine.pc == 4 && o.vm.machine.mem.stack.loadLE 4088 8 == 42
  | .error _ => false

private def runnerHostProgram : Program :=
  { accessProgram with
    text := #[0x0000000700000085, 0x95]
    isSyscall := fun k => k == 7 }

-- Synthetic handlers only: deliberately request an increased meter
-- to exercise the exact reference min clamp, including on failure.
private def runnerHost (fail : Bool) : FlatHandler Nat :=
  fun _ s env =>
    ⟨if fail then .fail (.syscallError .syscall) else .ok (),
      { s with cu := 100 }, env + 1⟩

def runnerHostWitness : Bool :=
  let o := runFlatFuel runnerHostProgram (runnerHost false) 2
    (accessState 0x200001000) 0
  match o.status with
  | .ok () => o.vm.cu == 0 && o.vm.machine.pc == 1 && o.env == 1
  | .error _ => false

def runnerHostFailureWitness : Bool :=
  let o := runFlatFuel runnerHostProgram (runnerHost true) 2
    (accessState 0x200001000) 0
  match o.status with
  | .error (.failed (.syscallError .syscall)) =>
    o.vm.cu == 1 && o.vm.machine.pc == 1 && o.env == 1
  | _ => false

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem runner_mixed_witness : runnerMixedWitness = true := by decide +kernel

theorem runner_host_witness : runnerHostWitness = true := by decide +kernel
theorem runner_host_failure_witness : runnerHostFailureWitness = true := by decide +kernel

end ThusCompact
