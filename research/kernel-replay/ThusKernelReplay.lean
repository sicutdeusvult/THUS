import Svm.Exec.Vm
import Svm.Exec.Loader

/-! Initial THUS adapter for the pinned reference and executable SVM.
The closed kernel examples below run a synthetic three-word program, not
the deployed Stake ELF. The generic equalities reuse upstream refinements;
they do not prove that the SVM model implements Agave for every input. -/
namespace ThusReplay

open Svm

theorem step_refines (p : Program) (s : VmState) :
    stepFast p s = step p s := by
  rw [← Svm.step_eq_stepFast]

theorem bounded_refines {σ : Type} (p : Program) (h : SyscallHandler σ)
    (fuel : Nat) (s : VmState) (env : σ) :
    runFuelFast p h fuel s env = runFuel p h fuel s env := by
  rw [← Svm.runFuel_eq_runFuelFast]

theorem loader_refines (features : FeatureSet) (account : Account) :
    Svm.Exec.Loader.readyProgram features account = Svm.readyProgram features account := by
  rw [← Svm.Exec.Loader.readyProgram_eq]

/-- mov64 r0, 40; add64 r0, 2; exit. No memory access or syscalls. -/
def exampleProgram : Program :=
  { version := .v0, text := #[0x00000028000000b7, 0x0000000200000007, 0x95]
    entryPc := 0, textOff := 0, isCalldest := fun _ => false
    isSyscall := fun _ => false, vasAdjust := false }

def exampleState (cu : Nat) : VmState :=
  exampleProgram.initState cu Memory.empty

/-- Status, r0, program counter, remaining compute. 0 is an exit;
1 is exhausted budget, 2 another fault, 3 a model gap. -/
def summarize (o : Outcome Unit) : Nat × Nat × Nat × Nat :=
  let status := match o.status with
    | .ok () => 0
    | .error (.failed .exceededMaxInstructions) => 1
    | .error (.failed _) => 2
    | .error (.gap _) => 3
  (status, (o.vm.getReg 0).toNat, o.vm.pc, o.vm.cu)

def exampleRun (fuel cu : Nat) : Nat × Nat × Nat × Nat :=
  summarize (runFuel exampleProgram noSyscalls fuel (exampleState cu) ())

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem kernel_exit : exampleRun 3 10 = (0, 42, 2, 7) := by
  decide +kernel

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem kernel_fuel_exhaustion : exampleRun 2 10 = (1, 42, 2, 0) := by
  decide +kernel

set_option maxRecDepth 8192 in
set_option maxHeartbeats 4000000 in
theorem kernel_meter_exhaustion : exampleRun 3 1 = (1, 40, 1, 0) := by
  decide +kernel

end ThusReplay
