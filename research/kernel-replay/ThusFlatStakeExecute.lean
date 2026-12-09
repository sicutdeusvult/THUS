import ThusStakeKernelModel
import ThusFlatHost

/-! Connect the bounded compact VM to the actual reference BPF instruction
path. Serialization, handler, CPI invoker, fault remapping, writeback and
top-level push/pop remain the pinned reference semantics. This module
establishes a logical path for future closed proofs; the conservative host
adapter can still be expensive and no complete kernel witness is claimed. -/
namespace ThusStakeKernel
open Svm ThusCompact

/-- Reference bpfExecute with only the VM runner factored through compact
initialization and exact reference-host transport. -/
def bpfExecuteFlat (invoke : Invoker) (env : ExecEnv) (t : TxnCtx)
    (instr : InstrInfo) (cu : Nat) (rp : ReadyProgram)
    (isDeprecated : Bool) : InstrOutcome := Id.run do
  let l := rp.loaded
  let f := env.features
  let cfg := SerializeCfg.ofFeatures f
  let sr ← match serializeParameters cfg t instr isDeprecated with
    | .ok sr => pure sr
    | .error e => return { txn := t, cu, result := .fail e }
  let hc := heapCost env.heapSize
  if hc > cu then return { txn := t, cu := 0, result := .fail .programEnvironmentSetupFailure }
  let cu := cu - hc
  if env.heapSize > heapMax then
    return { txn := t, cu, result := .fail .programEnvironmentSetupFailure }
  let p := rp.program
  let r2 := if f.active .provide_instruction_data_offset_in_vm_r2 then sr.instrDataAddr else 0
  let ctx : InvokeCtx :=
    { features := f, txn := t, instr, isDeprecated, sysvars := env.sysvars
      epochStakes := env.epochStakes, accMetas := sr.metas, regions := sr.regions }
  let out := runInitializedFlat p (syscallHandler f p.memCfg invoke) cu
    (l.image.extract 0 l.rodataSz) env.heapSize (sr.inputRegions t instr)
    t.resizeDelta (UInt64.ofNat r2) ctx
  match out.status with
  | .ok () => return bpfReturn cfg sr out.env.txn instr isDeprecated out.vm
  | .error (.gap g) => return { txn := t, cu := out.vm.cu, result := .gap g }
  | .error (.failed flt) =>
    let t := pullAccounts sr.regions instr out.env.txn out.vm.mem
    let isSyscallErr := match flt with | .syscallError _ => true | _ => false
    let cu := if f.active .deplete_cu_meter_on_vm_failure && !isSyscallErr then 0 else out.vm.cu
    let av : Option (Nat × Nat × Bool) := match flt with
      | .accessViolation v n st => some (v.toNat, n, st)
      | .syscallError (.accessViolation v n st) => some (v, n, st)
      | _ => none
    if cfg.vasAdjust then
      if let some (v, n, st) := av then
        if let some e := remapAccessViolation sr t instr isDeprecated v n st then
          return { txn := t, cu, result := .fail e }
    match flt with
    | .syscallError (.instr e) => return { txn := t, cu, result := .fail e }
    | _ => return { txn := t, cu, result := .fail .programFailedToComplete }

set_option maxRecDepth 8192 in
theorem bpfExecuteFlat_refines (invoke : Invoker) (env : ExecEnv) (t : TxnCtx)
    (instr : InstrInfo) (cu : Nat) (rp : ReadyProgram) (isDeprecated : Bool) :
    bpfExecuteFlat invoke env t instr cu rp isDeprecated =
      bpfExecute invoke env t instr cu rp isDeprecated := by
  -- The runner rewrite leaves independently elaborated but definitionally
  -- equal symbolic caller bodies. Close that remaining equality explicitly.
  simp only [bpfExecuteFlat, bpfExecute, runInitializedFlat_refines] <;> rfl

/-- Abstract the exact reference top-level caller over its BPF executor,
rather than comparing independently elaborated matchers on the large fixture.
The subtype equality is checked on the original definition. -/
private abbrev LinkedExecutor := Invoker → ExecEnv → TxnCtx → InstrInfo →
  Nat → ReadyProgram → Bool → InstrOutcome

private def linkedBody :
    { body : LinkedExecutor → Bool → Option InstrOutcome //
      body bpfExecute = executeLinked } :=
  ⟨_, by
    delta executeLinked
    generalize bpfExecute = executor
    rfl⟩

def executeLinkedFlat (signed : Bool) : Option InstrOutcome :=
  linkedBody.val bpfExecuteFlat signed

theorem executeLinkedFlat_refines (signed : Bool) :
    executeLinkedFlat signed = executeLinked signed := by
  have he : bpfExecuteFlat = bpfExecute := by
    funext invoke env t instr cu rp dep
    exact bpfExecuteFlat_refines invoke env t instr cu rp dep
  exact congrFun ((congrArg linkedBody.val he).trans linkedBody.property) signed

def witnessFlat (signed : Bool) : Bool :=
  match executeLinkedFlat signed with
  | some o => checkOutcome signed o
  | none => false

/-- Both original witness propositions are preserved exactly. This is
a semantic bridge, not evidence that the compact Boolean reduces in the
kernel within the resource bound. -/
theorem witnessFlat_refines (signed : Bool) : witnessFlat signed = witness signed := by
  simp only [witnessFlat, witness, executeLinkedFlat_refines] <;>
    (generalize executeLinked signed = outcome; cases outcome <;> rfl)

end ThusStakeKernel
