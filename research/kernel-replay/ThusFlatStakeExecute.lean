import ThusStakeKernelModel
import ThusFlatBpf

/-! Transport the generic executor refinement to the exact original fixture.
No concrete memory reduction is required by these correspondence theorems. -/
namespace ThusStakeKernel
open Svm ThusCompact

def executeLinkedFlat (signed : Bool) : Option InstrOutcome :=
  executeLinkedWith bpfExecuteFlat signed

theorem executeLinkedFlat_refines (signed : Bool) :
    executeLinkedFlat signed = executeLinked signed := by
  have he : bpfExecuteFlat = bpfExecute := by
    funext invoke env t instr cu rp dep
    exact bpfExecuteFlat_refines invoke env t instr cu rp dep
  exact congrArg (fun executor => executeLinkedWith executor signed) he

def witnessFlat (signed : Bool) : Bool :=
  match executeLinkedFlat signed with
  | some o => checkOutcome signed o
  | none => false

theorem witnessFlat_refines (signed : Bool) : witnessFlat signed = witness signed := by
  exact congrArg (fun outcome => match outcome with
    | some o => checkOutcome signed o
    | none => false) (executeLinkedFlat_refines signed)

end ThusStakeKernel
