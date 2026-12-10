import ThusStakeKernelModel
import ThusKernelSlice

/-! Native diagnostic checkpoints for the two exact linked fixtures. Only
the generic slice-composition theorems are proofs. The emitted summaries
are NOT independently kernel-checked intermediate-state certificates. -/
open Svm ThusReplay ThusStakeKernel ThusKernelSlice

private def record (attempts : Nat) (s : VmState) : String :=
  "{\"stepAttempts\":" ++ toString attempts ++ ",\"pc\":" ++ toString s.pc ++
  ",\"computeLeft\":" ++ toString s.cu ++ "}"

/-- Export the complete VM state, rather than only PC and meter. Shared
rodata is checked byte-for-byte before each export. Host InvokeCtx is NOT
serialized here; these are untrusted native VM candidates, not certificates. -/
private def fullVmRecord (dir : System.FilePath) (label : String)
    (attempt : Nat) (s : VmState) (rodata : ByteArray) : IO String := do
  unless s.mem.rodata == rodata do
    throw (IO.userError "VM checkpoint changed shared rodata")
  let stem := label ++ "-vm-" ++ toString attempt
  IO.FS.writeBinFile (dir / (stem ++ "-stack.bin")) s.mem.stack
  IO.FS.writeBinFile (dir / (stem ++ "-heap.bin")) s.mem.heap
  let mut inputs : Array String := #[]
  for r in s.mem.input do
    let i := inputs.size
    IO.FS.writeBinFile (dir / (stem ++ "-input-" ++ toString i ++ ".bin")) r.data
    inputs := inputs.push ("{\"vaddrOffset\":" ++ toString r.vaddrOffset ++
      ",\"addressSpaceReserved\":" ++ toString r.addressSpaceReserved ++
      ",\"writable\":" ++ toString r.writable ++
      ",\"hostBase\":" ++ toString r.hostBase ++
      ",\"bytes\":" ++ toString r.data.size ++ "}")
  let regs := s.reg.toArray.toList.map (fun x => toString x.toNat)
  let frames := s.frames.map (fun f =>
    "[" ++ String.intercalate "," [toString f.r6.toNat, toString f.r7.toNat,
      toString f.r8.toNat, toString f.r9.toNat, toString f.r10.toNat, toString f.pc] ++ "]")
  return "{\"stepAttempts\":" ++ toString attempt ++ ",\"pc\":" ++ toString s.pc ++
    ",\"computeLeft\":" ++ toString s.cu ++ ",\"registers\":[" ++
    String.intercalate "," regs ++ "],\"frames\":[" ++ String.intercalate "," frames ++
    "],\"resizeDelta\":" ++ toString s.mem.resizeDelta ++
    ",\"rodataBytes\":" ++ toString rodata.size ++
    ",\"stackBytes\":" ++ toString s.mem.stack.size ++
    ",\"heapBytes\":" ++ toString s.mem.heap.size ++
    ",\"input\":[" ++ String.intercalate "," inputs.toList ++ "]}"

/- Native host-context serialization for these two fixtures. Numeric and
boolean values are emitted without lossy floating-point conversion. The
five absent sysvars and unavailable epoch stakes are checked explicitly;
the three present sysvars carry BOTH decoded values and raw bytes.
The finite feature table is enumerated from the pinned SDK model.
This is evidence generation, not a proof of equality or reachability. -/
private def jList (xs : List String) : String :=
  "[" ++ String.intercalate "," xs ++ "]"

private def jObj (xs : List (String × String)) : String :=
  "{" ++ String.intercalate "," (xs.map fun (k,v) => "\"" ++ k ++ "\":" ++ v) ++ "}"

private def jBytes (b : ByteArray) : String :=
  jList (b.data.toList.map (fun x => toString x.toNat))

private def jNatOpt : Option Nat → String
  | none => "null"
  | some n => toString n

private def jInstr (i : InstrInfo) : String :=
  jObj [("programIdx", toString i.programIdx), ("data", jBytes i.data),
    ("accounts", jList (i.accounts.toList.map fun a =>
      jList [toString a.indexInTxn, toString a.indexInCaller,
        toString a.isWritable, toString a.isSigner]))]

private def jTxn (t : TxnCtx) : String :=
  jObj [("keys", jList (t.keys.toList.map fun k => jBytes k.bytes)),
    ("accounts", jList (t.accounts.toList.map fun a =>
      jObj [("lamports", toString a.lamports), ("owner", jBytes a.owner.bytes),
        ("executable", toString a.executable), ("data", jBytes a.data)])),
    ("resizeDelta", toString t.resizeDelta),
    ("returnData", jObj [("programId", jBytes t.returnData.programId.bytes),
      ("data", jBytes t.returnData.data)]),
    ("stack", jList (t.stack.map fun f =>
      jObj [("instr", jInstr f.instr), ("startLamports", toString f.startLamports)])),
    ("trace", jList (t.trace.toList.map fun f =>
      jObj [("instr", jInstr f.instr), ("stackHeight", toString f.stackHeight)])),
    ("currentIdx", toString t.currentIdx),
    ("txnInstrData", jList (t.txnInstrData.toList.map jBytes))]

private def jSysvars (v : SysvarCache) : IO String := do
  let some c := v.clockEntry | throw (IO.userError "Clock absent from host snapshot")
  let some r := v.rentEntry | throw (IO.userError "Rent absent from host snapshot")
  let some e := v.epochRewardsEntry | throw (IO.userError "EpochRewards absent from host snapshot")
  unless v.epochScheduleEntry.isNone && v.slotHashesEntry.isNone &&
      v.stakeHistoryEntry.isNone && v.lastRestartSlotEntry.isNone &&
      v.recentBlockhashesEntry.isNone do
    throw (IO.userError "Unexpected sysvar in fixture host snapshot")
  return jObj [
    ("clock", jObj [("data", jBytes c.data), ("value", jList [
      toString c.value.slot, toString c.value.epochStartTimestamp.toInt,
      toString c.value.epoch, toString c.value.leaderScheduleEpoch,
      toString c.value.unixTimestamp.toInt])]),
    ("rent", jObj [("data", jBytes r.data), ("value", jList [
      toString r.value.lamportsPerByteYear, toString r.value.exemptionThresholdBits,
      toString r.value.burnPercent.toNat])]),
    ("epochRewards", jObj [("data", jBytes e.data), ("value", jList [
      toString e.value.distributionStartHeight, toString e.value.partitionCount,
      jBytes e.value.parentBlockhash, toString e.value.totalPoints,
      toString e.value.totalRewards, toString e.value.distributedRewards,
      toString e.value.active])]),
    ("epochSchedule", "null"), ("slotHashes", "null"), ("stakeHistory", "null"),
    ("lastRestartSlot", "null"), ("recentBlockhashes", "null")]

private def hostRecord (dir : System.FilePath) (label : String)
    (attempt : Nat) (ctx : InvokeCtx) (terminal : Bool) : IO Unit := do
  match ctx.epochStakes with
  | .unavailable => pure ()
  | .known .. => throw (IO.userError "Unexpected epoch stake function in fixture")
  let sysvars ← jSysvars ctx.sysvars
  let features := jList (Feature.all.toList.map fun f =>
    jList [toString f.idPrefix.toNat, toString (ctx.features.active f),
      toString (ctx.features.activationSlot f)])
  let metas := jList (ctx.accMetas.toList.map fun a =>
    jList [toString a.originalDataLen, toString a.vmAddr, toString a.vmKeyAddr,
      toString a.vmOwnerAddr, toString a.vmLamportsAddr, toString a.vmDataAddr,
      jNatOpt a.regionIdx])
  let regions := jList (ctx.regions.toList.map fun r =>
    jList [toString r.bufOff, toString r.regionSz, toString r.addressSpaceReserved,
      toString r.writable, toString r.vaddrOffset, jNatOpt r.account, toString r.direct])
  IO.FS.writeFile (dir / (label ++ "-host-" ++ toString attempt ++ ".json"))
    (jObj [("schema", "\"thus-native-host-v1\""), ("case", "\"" ++ label ++ "\""),
      ("stepAttempts", toString attempt), ("terminal", toString terminal),
      ("kernelChecked", "false"), ("features", features), ("txn", jTxn ctx.txn),
      ("instr", jInstr ctx.instr), ("isDeprecated", toString ctx.isDeprecated),
      ("heapSz", toString ctx.heapSz), ("sysvars", sysvars), ("accMetas", metas),
      ("regions", regions), ("epochStakes", "\"unavailable\"")] ++ "\n")

/-- Record the complete selected region before/after an observed memory
operation. These files are untrusted witness candidates until linked and
checked by the compact representation's proofs. -/
private def memorySample (dir : System.FilePath) (label kind : String)
    (attempt : Nat) (pc word : Nat) (loc : Loc) (width : Nat) (value : UInt64)
    (before after : ByteArray) : IO Unit := do
  let stem := label ++ "-" ++ kind
  IO.FS.writeBinFile (dir / (stem ++ "-before.bin")) before
  IO.FS.writeBinFile (dir / (stem ++ "-after.bin")) after
  let region := match loc.region with
    | .unmapped => "unmapped"
    | .rodata => "rodata"
    | .stack => "stack"
    | .heap => "heap"
    | .input i => "input-" ++ toString i
  IO.FS.writeFile (dir / (stem ++ "-memory.json"))
    ("{\"schema\":1,\"case\":\"" ++ label ++ "\",\"kind\":\"" ++ kind ++
     "\",\"attempt\":" ++ toString attempt ++ ",\"pc\":" ++ toString pc ++
     ",\"word\":\"" ++ toString word ++ "\",\"region\":\"" ++ region ++
     "\",\"offset\":" ++ toString loc.off ++ ",\"width\":" ++ toString width ++
     ",\"value\":\"" ++ toString value.toNat ++ "\",\"bytes\":" ++
     toString before.size ++ ",\"kernelChecked\":false}\n")

private def traceCase (dir : System.FilePath) (signed : Bool) : IO Unit := do
  let label := if signed then "authorized" else "unsigned"
  let instr := fixtureInstr signed
  let t ← match fixturePushed signed with
    | .ok t => pure { t with returnData := {} }
    | .error e => throw (IO.userError s!"Fixture push failed: {repr e}")
  let cfg := SerializeCfg.ofFeatures fixtureEnv.features
  let sr ← match serializeParameters cfg t instr false with
    | .ok v => pure v
    | .error e => throw (IO.userError s!"Serialization failed: {repr e}")
  let hc := heapCost fixtureEnv.heapSize
  unless hc ≤ 200000 && fixtureEnv.heapSize ≤ heapMax do
    throw (IO.userError "Invalid heap budget")
  let p := linkedReady.program
  let mem : Memory :=
    { rodata := linkedReady.loaded.image.extract 0 linkedReady.loaded.rodataSz
      stack := Bytes.zeros stackMax
      heap := Bytes.zeros fixtureEnv.heapSize
      input := sr.inputRegions t instr
      resizeDelta := t.resizeDelta }
  let r2 := if fixtureEnv.features.active .provide_instruction_data_offset_in_vm_r2 then
      sr.instrDataAddr else 0
  let initial := p.initState (200000-hc) mem (UInt64.ofNat r2)
  let initialCtx : InvokeCtx :=
    { features := fixtureEnv.features, txn := t, instr, isDeprecated := false
      sysvars := fixtureEnv.sysvars, epochStakes := fixtureEnv.epochStakes
      accMetas := sr.metas, regions := sr.regions }
  let h := syscallHandler fixtureEnv.features p.memCfg (executeInstrN 4 fixtureEnv)
  let mut s := initial
  let mut ctx := initialCtx
  let mut records := #[record 0 s]
  IO.FS.writeBinFile (dir / (label ++ "-vm-rodata.bin")) initial.mem.rodata
  let first ← fullVmRecord dir label 0 s initial.mem.rodata
  let mut vmRecords := #[first]
  hostRecord dir label 0 ctx false
  let mut terminal : Option (Outcome InvokeCtx) := none
  let mut attempts := 0
  let mut syscalls := 0
  let mut sawLoad := false
  let mut sawStore := false
  let mut loads := 0
  let mut stores := 0
  for i in [0:200001] do
    attempts := i+1
    let stepResult := step p s
    match stepResult with
    | .syscall _ _ => syscalls := syscalls + 1
    | _ => pure ()
    match p.instrAt s.pc, stepResult with
    | some (.load sz d src off), .next next =>
      loads := loads+1
      if !sawLoad then
        let addr := s.getReg src + sx16 off
        let some loc := s.mem.translate p.memCfg addr sz.bytes false
          | throw (IO.userError "Observed successful load did not translate")
        let bytes := s.mem.bytes loc.region
        unless next.getReg d == s.mem.load loc sz.bytes do
          throw (IO.userError "Observed load mismatch")
        memorySample dir label "load" attempts s.pc p.text[s.pc]!.toNat loc sz.bytes
          (next.getReg d) bytes (next.mem.bytes loc.region)
        sawLoad := true
    | some (.store sz d off src), .next next =>
      stores := stores+1
      if !sawStore then
        let addr := s.getReg d + sx16 off
        let grown := s.mem.growForWrite p.memCfg addr sz.bytes
        let some loc := grown.translate p.memCfg addr sz.bytes true
          | throw (IO.userError "Observed successful store did not translate")
        let bytes := grown.bytes loc.region
        let value := src.sx s.toMachine
        unless next.mem.bytes loc.region == storeLE64 bytes loc.off value sz.bytes do
          throw (IO.userError "Observed store mismatch")
        memorySample dir label "store" attempts s.pc p.text[s.pc]!.toNat loc sz.bytes
          value bytes (next.mem.bytes loc.region)
        sawStore := true
    | _, _ => pure ()
    match runSlice p h 1 s ctx with
    | .more next nextCtx =>
      unless next.cu < s.cu do
        throw (IO.userError "Nondecreasing compute meter in continued step")
      s := next
      ctx := nextCtx
      if attempts % 64 == 0 then
        records := records.push (record attempts s)
        let checkpoint ← fullVmRecord dir label attempts s initial.mem.rodata
        vmRecords := vmRecords.push checkpoint
        hostRecord dir label attempts ctx false
    | .done o =>
      match o.status with
      | .ok () => hostRecord dir label attempts o.env true
      | .error e => throw (IO.userError s!"Unexpected VM termination: {repr e}")
      terminal := some o
      records := records.push (record attempts o.vm)
      let checkpoint ← fullVmRecord dir label attempts o.vm initial.mem.rodata
      vmRecords := vmRecords.push checkpoint
      break
  unless sawLoad && sawStore do
    throw (IO.userError "Required load/store samples absent")
  IO.println s!"{label}: {loads} successful memory loads, {stores} successful memory stores"
  let some final := terminal
    | throw (IO.userError "Trace exhausted its attempt limit")
  let o ← match final.status with
    | .ok () => pure (bpfReturn cfg sr final.env.txn instr false final.vm)
    | .error e => throw (IO.userError s!"Unexpected VM termination: {repr e}")
  let (t', balanced) := o.txn.pop
  let finished := match o.result, balanced with
    | .ok (), .error e => {o with txn := t', result := .fail e}
    | _, _ => {o with txn := t'}
  unless checkOutcome signed finished do
    throw (IO.userError s!"{label}: segmented executable trace differs from expected outcome")
  IO.FS.writeFile (dir / (label ++ "-native-checkpoints.json"))
    ("{\"schema\":\"thus-native-checkpoints-v1\",\"case\":\"" ++ label ++
     "\",\"kernelChecked\":false,\"completeStateCertificates\":false,\"stepAttempts\":" ++
     toString attempts ++ ",\"syscallInstructions\":" ++ toString syscalls ++ ",\"memoryLoads\":" ++ toString loads ++ ",\"memoryStores\":" ++ toString stores ++ ",\"stride\":64,\"computeConsumed\":" ++
     toString (200000-finished.cu) ++ ",\"expectedOutcomeMatched\":true,\"checkpoints\":[" ++
     String.intercalate "," records.toList ++ "]}\n")
  IO.FS.writeFile (dir / (label ++ "-vm-checkpoints.json"))
    ("{\"schema\":\"thus-native-vm-checkpoints-v1\",\"case\":\"" ++ label ++
     "\",\"kernelChecked\":false,\"hostEnvironmentCaptured\":false,\"checkpoints\":[" ++
     String.intercalate "," vmRecords.toList ++ "]}\n")
  IO.println s!"{label}: {vmRecords.size} full VM snapshot candidates exported (host context captured separately)."
  IO.println s!"{label}: segmented executable trace matched, {attempts} step attempts, {syscalls} syscall instructions; native trace only."

def main (args : List String) : IO Unit := do
  let [path] := args
    | throw (IO.userError "Usage: ThusTraceStake <output directory>")
  let dir := System.FilePath.mk path
  traceCase dir false
  traceCase dir true
