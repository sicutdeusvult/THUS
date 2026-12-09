import ThusStakeTerms

/-! Concrete, preloaded BPF instruction semantics. The executable loader
link is separately checked; the closed proof does not reduce the entire ELF
loader in the kernel. The input state is synthetic, not a historical bank. -/
namespace ThusStakeKernel
open Svm ThusReplay

private def key (n : UInt8) : Pubkey :=
  ⟨ByteArray.mk (Array.replicate 32 n), rfl⟩

def clock : ClockSysvar :=
  { slot := 469268065, epochStartTimestamp := 1700000000, epoch := 1099,
    leaderScheduleEpoch := 1100, unixTimestamp := 1700000000 }

def rent : RentSysvar := ⟨3480, 0x4000000000000000, 50⟩

def rewards : EpochRewardsSysvar :=
  ⟨0, 0, Bytes.zeros 32, 0, 0, 0, false⟩

def programDataKey : Pubkey :=
  (Pubkey.ofBytes? (programBytes.extract 4 36)).getD default

def programAccount : Account :=
  { lamports := 1, owner := Pubkey.bpfLoaderUpgradeable, executable := true, data := programBytes }

def programDataAccount : Account :=
  { lamports := 1, owner := Pubkey.bpfLoaderUpgradeable, executable := false, data := programDataBytes }

def stakeAccount : Account :=
  { lamports := 2002282880, owner := Pubkey.stakeProgram, executable := false, data := stakeBefore }

def authority : Account :=
  { lamports := 1000000000, owner := Pubkey.systemProgram, executable := false, data := ByteArray.empty }

def fixtureTxn : TxnCtx :=
  { keys := #[Pubkey.stakeProgram, key 1, key 2]
    accounts := #[programAccount, stakeAccount, authority], txnInstrData := #[instructionBytes] }

def fixtureEnv : ExecEnv :=
  { features := historicalFeatures, slot := clock.slot, epochStakes := .unavailable
    executables := #[(programDataKey, programDataAccount)]
    sysvars := { clockEntry := some ⟨clock, clockBytes⟩
                 rentEntry := some ⟨rent, rentBytes⟩
                 epochRewardsEntry := some ⟨rewards, rewardsBytes⟩ } }

def fixtureInstr (signed : Bool) : InstrInfo :=
  { programIdx := 0, data := instructionBytes
    accounts := #[
      { indexInTxn := 1, indexInCaller := 0, isWritable := true, isSigner := false },
      { indexInTxn := 2, indexInCaller := 1, isWritable := false, isSigner := signed }] }

def fixturePushed (signed : Bool) : Except InstrError TxnCtx :=
  let instr := fixtureInstr signed
  (fixtureTxn.beginTopLevel instr 0).push instr

/-- Preload the executable-linked image, then use reference BPF execution
and the ordinary recursive CPI invoker. Top-level push/pop and return-data
reset match the reference instruction path. No replacement syscall semantics. -/
def executeLinkedWith (executor : Invoker → ExecEnv → TxnCtx → InstrInfo →
    Nat → ReadyProgram → Bool → InstrOutcome) (signed : Bool) : Option InstrOutcome := do
  let t ← (fixturePushed signed).toOption
  let o := executor (executeInstrN 4 fixtureEnv) fixtureEnv
    {t with returnData := {}} (fixtureInstr signed) 200000 linkedReady false
  let (t', balanced) := o.txn.pop
  return match o.result, balanced with
  | .ok (), .error e => {o with txn := t', result := .fail e}
  | _, _ => {o with txn := t'}

def executeLinked (signed : Bool) : Option InstrOutcome :=
  executeLinkedWith bpfExecute signed

/-- The exact logical bridge for using a loader result as a preloaded input.
The premise is not asserted as a theorem about the captured ELF. -/
theorem preloaded_refines (invoke : Invoker) (env : ExecEnv) (t : TxnCtx)
    (instr : InstrInfo) (cu : Nat) (image : Account) (deprecated : Bool)
    (rp : ReadyProgram) (linked : readyProgram env.features image = some rp) :
    executeImage invoke env t instr cu image deprecated =
      bpfExecute invoke env t instr cu rp deprecated := by
  simp only [executeImage, linked]

/-- Prove record-update identity on an abstract program. Do not unfold the
concrete 23,367-word array when proving the structural equality. -/
private theorem replaceText_refines (p : Program) (words : Array UInt64)
    (h : words = p.text) :
    {p with text := words} = p := by
  subst words
  cases p
  rfl

/-- Abstract loader-to-program bridge. The text projection of toProgram is
definitionally l.textWords, regardless of the concrete loaded image. -/
private theorem loadedText_refines (l : Elf.Loaded) (f : FeatureSet)
    (words : Array UInt64) (h : words = l.textWords) :
    {l.toProgram f with text := words} = l.toProgram f :=
  replaceText_refines (l.toProgram f) words h

/-- Word equality links the generated explicit text to the model's decoder.
Executable verification checks this premise on all 23,367 words. -/
theorem linked_words_refine (h : linkedWords = linkedLoaded.textWords) :
    linkedProgram = linkedLoaded.toProgram historicalFeatures :=
  loadedText_refines linkedLoaded historicalFeatures linkedWords h

def sameAccount (a b : Account) : Bool :=
  a.lamports == b.lamports && decide (a.owner = b.owner) &&
  a.executable == b.executable && a.data == b.data

def resultMatches (signed : Bool) : Completion InstrError → Bool
  | .ok () => signed
  | .fail .missingRequiredSignature => !signed
  | _ => false

/-- Exact, non-vacuous expected outcome, budget and every visible account
byte, including the program account and the untouched authority. -/
def checkOutcome (signed : Bool) (o : InstrOutcome) : Bool :=
  resultMatches signed o.result &&
  o.cu == (if signed then 189028 else 198521) &&
  o.txn.keys == fixtureTxn.keys &&
  o.txn.accounts.size == 3 &&
  sameAccount o.txn.accounts[0]! programAccount &&
  sameAccount o.txn.accounts[1]! {stakeAccount with data := if signed then stakeAfter else stakeBefore} &&
  sameAccount o.txn.accounts[2]! authority &&
  o.txn.returnData.data.isEmpty && o.txn.stack.isEmpty

/-- Share the outcome eliminator between reference and compact witnesses.
This is the original exact check, factored to avoid comparing separately
elaborated matchers on the large concrete execution. -/
def witnessFromOutcome (signed : Bool) (outcome : Option InstrOutcome) : Bool :=
  match outcome with
  | some o => checkOutcome signed o
  | none => false

def witness (signed : Bool) : Bool :=
  witnessFromOutcome signed (executeLinked signed)

end ThusStakeKernel
