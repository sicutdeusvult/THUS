import ThusStakeKernelModel
import ThusFastHost

/-! Link the paged interpreter to the two original Stake witness
propositions.

`witness_of_run` reduces `witness signed = true` (the unchanged statement
in `ThusStakeKernelModel`) to closed facts that the kernel can evaluate on
paged data:

* the instruction push and the reference parameter serialization succeed,
  and the serialization has a single input region covering its buffer;
* the paged initial state equals an explicit checkpoint;
* the reference `runFuel` from that checkpoint ends in an explicit state
  (obtained from checked slices via `stake_resume` / `stake_done`);
* the reference writeback and the original outcome check hold on that
  state, with the deserializer reading the paged input region.

Every bridge below is an equality with the reference definition. The
executor, serializer, deserializer, syscall table and outcome check are
the pinned reference ones; nothing is assumed about them. No axiom. -/
namespace ThusStakeKernel
open Svm ThusFast ThusReplay

deriving instance DecidableEq for Svm.RegionDesc
deriving instance DecidableEq for Svm.AccMeta

/-! ### The linked program on the paged image -/

def stakeFp : FProg :=
  { p := linkedProgram, image := loadedBuf, textAt := linkedTextAt, textCnt := linkedTextCnt }

theorem stakeFp_linked : stakeFp.Linked where
  fetch pc := by
    show linkedWords[pc]? = _
    rw [linkedWords_get?]
    rfl
  size := linkedWords_size

/-- The VM's read-only region is the whole paged image. -/
theorem linked_rodata (h : linkedLoaded.rodataSz = loadedBuf.size) :
    linkedReady.loaded.image.extract 0 linkedReady.loaded.rodataSz = loadedBuf.toBytes := by
  show loadedBuf.toBytes.extract 0 linkedLoaded.rodataSz = loadedBuf.toBytes
  rw [h, ← PBuf.size_refines, ByteArray.extract_zero_size]

/-! ### The fixture's instruction context -/

def pushedTxn (signed : Bool) : TxnCtx :=
  match fixturePushed signed with
  | .ok t => t
  | .error _ => fixtureTxn

theorem pushed_ok (signed : Bool) (h : (fixturePushed signed).isOk = true) :
    fixturePushed signed = .ok (pushedTxn signed) := by
  unfold pushedTxn
  cases hp : fixturePushed signed with
  | ok t => rfl
  | error e =>
    rw [hp] at h
    cases h

def stakeTxn (signed : Bool) : TxnCtx := { pushedTxn signed with returnData := {} }

def stakeCfg : SerializeCfg := SerializeCfg.ofFeatures fixtureEnv.features

def stakeSerialized (signed : Bool) : Except InstrError Serialized :=
  serializeParameters stakeCfg (stakeTxn signed) (fixtureInstr signed) false

def stakeSr (signed : Bool) : Serialized :=
  match stakeSerialized signed with
  | .ok sr => sr
  | .error _ =>
    { buffer := ByteArray.empty, regions := #[], metas := #[], preLens := #[], instrDataAddr := 0 }

theorem serialized_ok (signed : Bool) (h : (stakeSerialized signed).isOk = true) :
    stakeSerialized signed = .ok (stakeSr signed) := by
  unfold stakeSr
  cases hp : stakeSerialized signed with
  | ok sr => rfl
  | error e =>
    rw [hp] at h
    cases h

def stakeCtx (signed : Bool) : InvokeCtx :=
  { features := fixtureEnv.features, txn := stakeTxn signed, instr := fixtureInstr signed
    isDeprecated := false, sysvars := fixtureEnv.sysvars, epochStakes := fixtureEnv.epochStakes
    accMetas := (stakeSr signed).metas, regions := (stakeSr signed).regions }

def stakeHandler : SyscallHandler InvokeCtx :=
  syscallHandler fixtureEnv.features linkedProgram.memCfg (executeInstrN 4 fixtureEnv)

def stakeHostEnv (signed : Bool) : HostEnv :=
  { img := loadedBuf, ctx := stakeCtx signed, cfg := linkedProgram.memCfg }

/-- The paged host for this fixture. -/
def stakeHost (signed : Bool) : ROHandler := fastHost fixtureEnv.features (stakeHostEnv signed)

theorem stakeHost_sound (signed : Bool) (key : U32) (s : FVm) (status : Completion Fault)
    (s' : FVm) (h : stakeHost signed key s = some (status, s')) :
    stakeHandler key (s.toRef loadedBuf) (stakeCtx signed) =
      ⟨status, s'.toRef loadedBuf, stakeCtx signed⟩ :=
  fastHost_sound fixtureEnv.features (stakeHostEnv signed) (executeInstrN 4 fixtureEnv)
    key s status s' h

/-- A checked slice advances the reference run to the next checkpoint. -/
theorem stake_resume (signed : Bool) (n remaining : Nat) (s next : FVm)
    (checked : runSliceRO stakeFp (stakeHost signed) n s = some (.more next)) :
    runFuel linkedProgram stakeHandler (n + remaining) (s.toRef loadedBuf) (stakeCtx signed) =
      runFuel linkedProgram stakeHandler remaining (next.toRef loadedBuf) (stakeCtx signed) :=
  resume_fast stakeFp stakeFp_linked stakeHandler (stakeCtx signed) (stakeHost signed)
    (stakeHost_sound signed) n remaining s next checked

/-- A checked terminal slice gives the complete reference outcome. -/
theorem stake_done (signed : Bool) (n remaining : Nat) (s final : FVm)
    (status : Completion Fault)
    (checked : runSliceRO stakeFp (stakeHost signed) n s = some (.done status final)) :
    runFuel linkedProgram stakeHandler (n + remaining) (s.toRef loadedBuf) (stakeCtx signed) =
      ⟨status, final.toRef loadedBuf, stakeCtx signed⟩ :=
  done_fast stakeFp stakeFp_linked stakeHandler (stakeCtx signed) (stakeHost signed)
    (stakeHost_sound signed) n remaining s final status checked

/-! ### Initial state -/

def stakeCu : Nat := 200000 - heapCost fixtureEnv.heapSize

def stakeR2 (signed : Bool) : Nat :=
  if fixtureEnv.features.active .provide_instruction_data_offset_in_vm_r2 then
    (stakeSr signed).instrDataAddr
  else 0

/-- The paged initial VM state. Registers, entry pc and meter come from the
reference `initState`; the input region is the reference serialization
buffer converted in one pass. `reserved` is the region's address-space
size, checked against the reference region descriptor in `stakeInit_refines`. -/
def stakeInit (signed : Bool) (reserved : Nat) : FVm :=
  let shadow := linkedProgram.initState stakeCu Memory.empty (UInt64.ofNat (stakeR2 signed))
  { reg := shadow.reg, pc := shadow.pc, frames := shadow.frames, cu := shadow.cu
    mem :=
      { stack := PBuf.zeros stackMax 0, heap := PBuf.zeros fixtureEnv.heapSize 0
        input := #[{ vaddrOffset := 0, data := PBuf.ofBytes 0 (stakeSr signed).buffer
                     addressSpaceReserved := reserved, writable := true, hostBase := 0 }]
        resizeDelta := (stakeTxn signed).resizeDelta } }

/-- The single input region of the legacy serialization layout: the whole
buffer, writable, at offset zero. -/
def inputDesc (reserved : Nat) : RegionDesc :=
  { bufOff := 0, regionSz := reserved, addressSpaceReserved := reserved, writable := true
    vaddrOffset := 0, account := none, direct := false }

theorem linked_rodataSize : linkedLoaded.rodataSz = loadedBuf.size := by decide +kernel

theorem stakeCu_eq : stakeCu = 200000 := by decide +kernel

theorem stakeHeap_fits : ¬ fixtureEnv.heapSize > heapMax := by decide +kernel

/-- The paged initial state denotes exactly the state `bpfExecute` starts
the VM in. Nothing is evaluated here: zero regions and the image are equal
by the paged-buffer laws, the input by the conversion law. -/
theorem stakeInit_refines (signed : Bool) (reserved : Nat)
    (hreg : (stakeSr signed).regions = #[inputDesc reserved])
    (hsize : (stakeSr signed).buffer.size = reserved) :
    (stakeInit signed reserved).toRef loadedBuf =
      linkedReady.program.initState (200000 - heapCost fixtureEnv.heapSize)
        { rodata := linkedReady.loaded.image.extract 0 linkedReady.loaded.rodataSz
          stack := Bytes.zeros stackMax
          heap := Bytes.zeros fixtureEnv.heapSize
          input := (stakeSr signed).inputRegions (stakeTxn signed) (fixtureInstr signed)
          resizeDelta := (stakeTxn signed).resizeDelta }
        (UInt64.ofNat (if fixtureEnv.features.active .provide_instruction_data_offset_in_vm_r2 then
          (stakeSr signed).instrDataAddr else 0)) := by
  have hin : (stakeSr signed).inputRegions (stakeTxn signed) (fixtureInstr signed) =
      (#[{ vaddrOffset := 0, data := PBuf.ofBytes 0 (stakeSr signed).buffer
           addressSpaceReserved := reserved, writable := true, hostBase := 0 }] :
        Array FInput).map FInput.toRef := by
    have hext : (stakeSr signed).buffer.extract 0 (0 + reserved) = (stakeSr signed).buffer := by
      rw [Nat.zero_add, ← hsize, ByteArray.extract_zero_size]
    simp only [Serialized.inputRegions, hreg, inputDesc, List.map_toArray, List.map_cons,
      List.map_nil, Bool.false_eq_true, ite_false, hext, FInput.toRef, PBuf.ofBytes_refines]
  have hstack : Bytes.zeros stackMax = (PBuf.zeros stackMax 0).toBytes := rfl
  have hheap : Bytes.zeros fixtureEnv.heapSize = (PBuf.zeros fixtureEnv.heapSize 0).toBytes := rfl
  rw [linked_rodata linked_rodataSize, hin, hstack, hheap]
  rfl

/-! ### The reference executor around the VM run -/

/-- With a successful serialization and heap budget, `bpfExecute` is the
reference writeback applied to the outcome of the reference VM run. -/
theorem bpfExecute_of_run (invoke : Invoker) (env : ExecEnv) (t : TxnCtx) (instr : InstrInfo)
    (cu : Nat) (rp : ReadyProgram) (dep : Bool) (sr : Serialized)
    (hser : serializeParameters (SerializeCfg.ofFeatures env.features) t instr dep = .ok sr)
    (hheap : ¬ heapCost env.heapSize > cu) (hmax : ¬ env.heapSize > heapMax)
    (vm : VmState) (ctx' : InvokeCtx)
    (hrun : run rp.program (syscallHandler env.features rp.program.memCfg invoke)
        (rp.program.initState (cu - heapCost env.heapSize)
          { rodata := rp.loaded.image.extract 0 rp.loaded.rodataSz, stack := Bytes.zeros stackMax
            heap := Bytes.zeros env.heapSize, input := sr.inputRegions t instr
            resizeDelta := t.resizeDelta }
          (UInt64.ofNat (if env.features.active .provide_instruction_data_offset_in_vm_r2 then
            sr.instrDataAddr else 0)))
        { features := env.features, txn := t, instr, isDeprecated := dep, sysvars := env.sysvars
          epochStakes := env.epochStakes, accMetas := sr.metas, regions := sr.regions } =
      ⟨.ok (), vm, ctx'⟩) :
    bpfExecute invoke env t instr cu rp dep =
      bpfReturn (SerializeCfg.ofFeatures env.features) sr ctx'.txn instr dep vm := by
  simp only [bpfExecute, hser, hheap, hmax, pure_bind, ite_false, hrun]
  rfl

/-- The top-level pop applied by `executeLinkedWith`. -/
def popOutcome (o : InstrOutcome) : InstrOutcome :=
  let (t', balanced) := o.txn.pop
  match o.result, balanced with
  | .ok (), .error e => {o with txn := t', result := .fail e}
  | _, _ => {o with txn := t'}

/-- Stated for an arbitrary executor, so that no proof step can depend on
reducing the concrete one. -/
theorem executeLinkedWith_eq (executor : Invoker → ExecEnv → TxnCtx → InstrInfo →
    Nat → ReadyProgram → Bool → InstrOutcome) (signed : Bool)
    (h : (fixturePushed signed).isOk = true) :
    executeLinkedWith executor signed =
      some (popOutcome (executor (executeInstrN 4 fixtureEnv) fixtureEnv (stakeTxn signed)
        (fixtureInstr signed) 200000 linkedReady false)) := by
  unfold executeLinkedWith
  rw [pushed_ok signed h]
  rfl

theorem executeLinked_eq (signed : Bool) (h : (fixturePushed signed).isOk = true) :
    executeLinked signed =
      some (popOutcome (bpfExecute (executeInstrN 4 fixtureEnv) fixtureEnv (stakeTxn signed)
        (fixtureInstr signed) 200000 linkedReady false)) :=
  executeLinkedWith_eq bpfExecute signed h

/-! ### Writeback from the paged input region -/

/-- The reference `abiV1Step` with its three reads of the serialization
buffer made explicit parameters: a slice, a 64-bit load and the length. -/
def abiV1StepWith (cfg : SerializeCfg) (instr : InstrInfo) (preLens : Array Nat)
    (slice : Nat → Nat → ByteArray) (load : Nat → Nat) (size : Nat)
    (i : Nat) (cursor : Nat × Array Nat) : Deserialize.M (ForInStep (Nat × Array Nat)) := do
  let idx := (instr.accounts.getD i default).indexInTxn
  let base := cursor.1
  if cursor.2.contains idx then return .yield (base + AlignedRecord.duplicateSize, cursor.2)
  let seen := cursor.2.push idx
  let owner := slice (base + AlignedRecord.ownerOff) 32
  let lamports := load (base + AlignedRecord.lamportsOff)
  if lamports ≠ (← Deserialize.acctOf instr i).lamports then
    Deserialize.upd (·.setLamports instr i lamports)
  let postLen := load (base + AlignedRecord.dataLenOff)
  let start := base + AlignedRecord.dataOff
  let preLen := preLens.getD i 0
  let alignPad := Serialize.alignUp preLen bpfAlignOfU128 - preLen
  if postLen - preLen > maxPermittedDataIncrease ∨ postLen > maxPermittedDataLength then
    throw .invalidRealloc
  let postData := slice start postLen
  let acc ← Deserialize.acctOf instr i
  if !cfg.vasAdjust then
    if start + postLen > size then throw .invalidArgument
    match (← get).canDataBeResized instr i postLen with
    | .ok () => Deserialize.upd (·.setDataFromSlice instr i postData)
    | .error e =>
      if acc.data.size ≠ postLen ∨ acc.data ≠ postData then throw e
  else if !cfg.directMapping && ((← get).canDataBeChanged instr i).isOk then
    if start + postLen > size then throw .invalidArgument
    Deserialize.upd (·.setDataFromSlice instr i postData)
  else if acc.data.size ≠ postLen then
    Deserialize.upd (·.setDataLength instr i postLen)
  let reserved := if !(cfg.vasAdjust && cfg.directMapping)
    then maxPermittedDataIncrease + preLen + alignPad else bpfAlignOfU128
  let some ownerKey := Pubkey.ofBytes? owner | throw .invalidArgument
  if (← Deserialize.acctOf instr i).owner ≠ ownerKey then
    Deserialize.upd (·.setOwner instr i ownerKey)
  return .yield (start + reserved + AlignedRecord.rentEpochSize, seen)

set_option maxHeartbeats 4000000 in
/-- Instantiated with the reference `ByteArray` reads, this is the
reference step, by unfolding alone. -/
theorem abiV1StepWith_ref (cfg : SerializeCfg) (instr : InstrInfo) (preLens : Array Nat)
    (buf : ByteArray) :
    abiV1StepWith cfg instr preLens (fun off n => buf.extract off (off + n))
      (fun off => Deserialize.u64At buf off) buf.size =
      Deserialize.abiV1Step cfg instr preLens buf := by
  funext i cursor
  unfold abiV1StepWith Deserialize.abiV1Step
  rfl

/-- The same step reading a paged buffer. -/
def abiV1StepFast (cfg : SerializeCfg) (instr : InstrInfo) (preLens : Array Nat) (buf : PBuf) :
    Nat → Nat × Array Nat → Deserialize.M (ForInStep (Nat × Array Nat)) :=
  abiV1StepWith cfg instr preLens (fun off n => buf.slice off n) (fun off => buf.load off 8)
    buf.size

theorem abiV1StepFast_eq (cfg : SerializeCfg) (instr : InstrInfo) (preLens : Array Nat)
    (buf : PBuf) :
    abiV1StepFast cfg instr preLens buf = Deserialize.abiV1Step cfg instr preLens buf.toBytes := by
  have hslice : (fun off n => buf.slice off n) =
      (fun off n => buf.toBytes.extract off (off + n)) := by
    funext off n
    exact PBuf.slice_refines buf off n
  have hload : (fun off => buf.load off 8) = (fun off => Deserialize.u64At buf.toBytes off) := by
    funext off
    exact PBuf.load_refines' buf off 8
  rw [← abiV1StepWith_ref, abiV1StepFast, hslice, hload, PBuf.size_refines]

def deserializeFast (cfg : SerializeCfg) (t : TxnCtx) (instr : InstrInfo) (preLens : Array Nat)
    (buf : PBuf) : Except InstrError Unit × TxnCtx :=
  (ExceptT.run (do
    let _ ← forIn [0:instr.accounts.size] (8, #[]) (abiV1StepFast cfg instr preLens buf)
    pure () : Deserialize.M Unit)).run t

theorem deserializeFast_eq (cfg : SerializeCfg) (t : TxnCtx) (instr : InstrInfo)
    (preLens : Array Nat) (buf : PBuf) :
    deserializeFast cfg t instr preLens buf =
      deserializeParameters cfg t instr false preLens buf.toBytes := by
  simp only [deserializeFast, deserializeParameters, Deserialize.abiV1, abiV1StepFast_eq,
    Bool.false_eq_true, ite_false]

/-- With one buffer-backed region at offset zero that is at least as long
as the serialization buffer, the buffer after execution is that region. -/
theorem bufferAfter_single (sr : Serialized) (d : RegionDesc) (r : InputRegion)
    (hreg : sr.regions = #[d]) (hdirect : d.direct = false) (hoff : d.bufOff = 0)
    (hsize : sr.buffer.size ≤ r.data.size) : sr.bufferAfter #[r] = r.data := by
  have h := PBuf.copySlice_cover r.data sr.buffer hsize
  have hzip : (#[d] : Array RegionDesc).zip #[r] = #[(d, r)] := by simp
  unfold Serialized.bufferAfter
  rw [hreg, hzip]
  simpa [hdirect, hoff] using h

/-- The reference `bpfReturn` with the writeback reading the paged region. -/
def fastReturn (cfg : SerializeCfg) (regions : Array RegionDesc) (preLens : Array Nat)
    (t : TxnCtx) (instr : InstrInfo) (img : PBuf) (s : FVm) (buf : PBuf) : InstrOutcome :=
  Id.run do
    let t := pullAccounts regions instr t (s.mem.toMemory img)
    let cu := s.cu
    let status := (s.reg[0]).toNat
    if status ≠ 0 then return { txn := t, cu, result := .fail (programError status) }
    let (result, t) := deserializeFast cfg t instr preLens buf
    return { txn := t, cu, result := .ofExcept result }

theorem bpfReturn_fast (cfg : SerializeCfg) (sr : Serialized) (t : TxnCtx) (instr : InstrInfo)
    (img : PBuf) (s : FVm) (buf : PBuf)
    (hbuf : sr.bufferAfter (s.mem.toMemory img).input = buf.toBytes) :
    bpfReturn cfg sr t instr false (s.toRef img) =
      fastReturn cfg sr.regions sr.preLens t instr img s buf := by
  simp only [bpfReturn, fastReturn, deserializeFast_eq, ← hbuf]
  rfl

/-! ### The two closed checks and the final composition -/

/-- Closed setup facts for one fixture, decided by kernel evaluation: the
instruction push and reference serialization succeed, the serialization is
one region over its whole buffer with the stated pre-lengths, and the paged
initial state is the explicit first checkpoint. -/
def initCheck (signed : Bool) (reserved : Nat) (preLens : Array Nat) (cp0 : FVm) : Bool :=
  (fixturePushed signed).isOk && (stakeSerialized signed).isOk &&
  decide ((stakeSr signed).regions = #[inputDesc reserved]) &&
  decide ((stakeSr signed).buffer.size = reserved) &&
  decide ((stakeSr signed).preLens = preLens) &&
  decide (stakeInit signed reserved = cp0) &&
  decide (cp0.cu = 200000)

/-- The input region contents of a final state. -/
def finalInput (s : FVm) : PBuf :=
  match s.mem.input[0]? with
  | some r => r.data
  | none => PBuf.zeros 0 0

/-- Closed facts about the final state, decided by kernel evaluation: its
input is the single serialization region, and the reference writeback,
top-level pop and the original outcome check succeed on it. -/
def finalCheck (signed : Bool) (reserved : Nat) (preLens : Array Nat) (final : FVm) : Bool :=
  decide (final.mem.input =
    #[{ vaddrOffset := 0, data := finalInput final, addressSpaceReserved := reserved
        writable := true, hostBase := 0 }]) &&
  decide (reserved ≤ (finalInput final).size) &&
  witnessFromOutcome signed (some (popOutcome (fastReturn stakeCfg #[inputDesc reserved] preLens
    (stakeTxn signed) (fixtureInstr signed) loadedBuf final (finalInput final))))

/-- The original witness proposition from the two closed checks and the
complete reference run between the first checkpoint and the final state.
The run hypothesis is about the unmodified `Svm.runFuel` with the unmodified
syscall handler; it is supplied by composing checked slices. -/
theorem witness_of_run (signed : Bool) (reserved : Nat) (preLens : Array Nat) (cp0 final : FVm)
    (hinit : initCheck signed reserved preLens cp0 = true)
    (hrun : runFuel linkedProgram stakeHandler 200001 (cp0.toRef loadedBuf) (stakeCtx signed) =
      ⟨.ok (), final.toRef loadedBuf, stakeCtx signed⟩)
    (hfinal : finalCheck signed reserved preLens final = true) :
    witness signed = true := by
  simp only [initCheck, Bool.and_eq_true, decide_eq_true_eq] at hinit
  obtain ⟨⟨⟨⟨⟨⟨hpush, hser⟩, hreg⟩, hsize⟩, hpre⟩, hcp0⟩, hcu⟩ := hinit
  simp only [finalCheck, Bool.and_eq_true, decide_eq_true_eq] at hfinal
  obtain ⟨⟨hfin, hlen⟩, hcheck⟩ := hfinal
  -- The reference VM run, from the state `bpfExecute` constructs.
  have hstart := stakeInit_refines signed reserved hreg hsize
  rw [hcp0] at hstart
  have hfuel : (cp0.toRef loadedBuf).cu + 1 = 200001 := by
    show cp0.cu + 1 = 200001
    rw [hcu]
  have hvm : run linkedReady.program
      (syscallHandler fixtureEnv.features linkedReady.program.memCfg (executeInstrN 4 fixtureEnv))
      (cp0.toRef loadedBuf) (stakeCtx signed) =
      ⟨.ok (), final.toRef loadedBuf, stakeCtx signed⟩ := by
    show runFuel linkedProgram stakeHandler ((cp0.toRef loadedBuf).cu + 1) (cp0.toRef loadedBuf)
      (stakeCtx signed) = _
    rw [hfuel]
    exact hrun
  rw [hstart] at hvm
  -- The reference executor around it.
  have hheap : ¬ heapCost fixtureEnv.heapSize > 200000 := by
    have h := stakeCu_eq
    unfold stakeCu at h
    omega
  have hexec := bpfExecute_of_run (executeInstrN 4 fixtureEnv) fixtureEnv (stakeTxn signed)
    (fixtureInstr signed) 200000 linkedReady false (stakeSr signed)
    (serialized_ok signed hser) hheap stakeHeap_fits (final.toRef loadedBuf) (stakeCtx signed) hvm
  -- The reference writeback, reading the paged input region.
  have hbuf : (stakeSr signed).bufferAfter (final.mem.toMemory loadedBuf).input =
      (finalInput final).toBytes := by
    have hmap : (#[{ vaddrOffset := 0, data := finalInput final, addressSpaceReserved := reserved
                     writable := true, hostBase := 0 }] : Array FInput).map FInput.toRef =
        #[FInput.toRef { vaddrOffset := 0, data := finalInput final
                         addressSpaceReserved := reserved, writable := true, hostBase := 0 }] := by
      simp only [List.map_toArray, List.map_cons, List.map_nil]
    have hle : (stakeSr signed).buffer.size ≤ (finalInput final).toBytes.size := by
      rw [hsize, PBuf.size_refines]
      exact hlen
    show (stakeSr signed).bufferAfter (final.mem.input.map FInput.toRef) = _
    rw [hfin, hmap]
    exact bufferAfter_single (stakeSr signed) (inputDesc reserved)
      (FInput.toRef { vaddrOffset := 0, data := finalInput final
                      addressSpaceReserved := reserved, writable := true, hostBase := 0 })
      hreg rfl rfl hle
  have hret := bpfReturn_fast stakeCfg (stakeSr signed) (stakeTxn signed) (fixtureInstr signed)
    loadedBuf final (finalInput final) hbuf
  rw [hreg, hpre] at hret
  -- The original statement.
  unfold witness
  rw [executeLinked_eq signed hpush, hexec]
  show witnessFromOutcome signed (some (popOutcome (bpfReturn stakeCfg (stakeSr signed)
    (stakeTxn signed) (fixtureInstr signed) false (final.toRef loadedBuf)))) = true
  rw [hret]
  exact hcheck

end ThusStakeKernel
