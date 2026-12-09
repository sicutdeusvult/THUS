import Svm.Exec
import ThusHistoricalFeatures

/-! Execute the exact captured Stake program through the reference model's
top-level instruction path, with its proved compiler replacements. The
accounts other than the program identity data, their lamports, clock and
sysvars are synthetic. This is native execution, not closed kernel evaluation
or replay of a historical transaction. -/
namespace ThusDeactivate
open Svm ThusReplay

private def key (n : UInt8) : Pubkey :=
  ⟨ByteArray.mk (Array.replicate 32 n), rfl⟩

private def sameMeta (a b : Account) : Bool :=
  a.lamports == b.lamports && decide (a.owner = b.owner) &&
    a.executable == b.executable

private def sameAccount (a b : Account) : Bool :=
  sameMeta a b && a.data == b.data

private def runCase (dir : System.FilePath) (label : String)
    (env : ExecEnv) (t : TxnCtx) (data : ByteArray) (signed : Bool) : IO Unit := do
  let instr : InstrInfo :=
    { programIdx := 0, data
      accounts := #[
        { indexInTxn := 1, indexInCaller := 0, isWritable := true, isSigner := false },
        { indexInTxn := 2, indexInCaller := 1, isWritable := false, isSigner := signed }] }
  let cu := 200000
  let o := executeTopLevel env t instr cu 0
  let status ← match o.result with
    | .ok () => pure "success"
    | .fail .missingRequiredSignature => pure "missing-signature"
    | .fail e => throw (IO.userError s!"{label}: unexpected instruction error {repr e}")
    | .gap g => throw (IO.userError s!"{label}: unmodeled execution {repr g}")
  unless status == (if signed then "success" else "missing-signature") do
    throw (IO.userError s!"{label}: wrong outcome {status}")
  unless o.txn.keys == t.keys && o.txn.accounts.size == t.accounts.size do
    throw (IO.userError "Account identity/table changed")
  unless o.cu < cu && o.txn.stack.isEmpty && o.txn.returnData.data.isEmpty do
    throw (IO.userError "Unexpected meter, stack or return data")
  unless sameAccount o.txn.accounts[0]! t.accounts[0]! &&
      sameMeta o.txn.accounts[1]! t.accounts[1]! &&
      sameAccount o.txn.accounts[2]! t.accounts[2]! do
    throw (IO.userError "Unexpected account metadata or unrelated account change")
  for i in [:o.txn.accounts.size] do
    IO.FS.writeBinFile (dir / (label ++ "-account-" ++ toString i ++ ".bin"))
      o.txn.accounts[i]!.data
  IO.FS.writeBinFile (dir / (label ++ "-return.bin")) o.txn.returnData.data
  IO.FS.writeFile (dir / (label ++ "-result.json"))
    ("{\"schema\":\"thus-stake-deactivate-v1\",\"case\":\"" ++ label ++
      "\",\"status\":\"" ++ status ++ "\",\"computeBefore\":200000,\"computeAfter\":" ++
      toString o.cu ++ ",\"accountMetadataUnchanged\":true,\"keysUnchanged\":true," ++
      "\"committed\":false,\"kernelExecution\":false}\n")
  IO.println s!"{label}: {status}; {cu-o.cu} model compute units consumed"

def main (args : List String) : IO Unit := do
  let [path] := args
    | throw (IO.userError "Usage: ThusDeactivate <fixture directory>")
  let dir := System.FilePath.mk path
  let programBytes ← IO.FS.readBinFile (dir / "program-before.bin")
  let programData ← IO.FS.readBinFile (dir / "programdata-before.bin")
  let stake ← IO.FS.readBinFile (dir / "stake-before.bin")
  let ixData ← IO.FS.readBinFile (dir / "deactivate-instruction.bin")
  let clockRaw ← IO.FS.readBinFile (dir / "clock-before.bin")
  let rentRaw ← IO.FS.readBinFile (dir / "rent-before.bin")
  let epochRewardsRaw ← IO.FS.readBinFile (dir / "epoch-rewards-before.bin")
  unless programBytes.size == 36 && programData.size == 212101 &&
      stake.size == 200 && ixData == ByteArray.mk #[5,0,0,0] do
    throw (IO.userError "Unexpected fixture shape")
  let some pd := Pubkey.ofBytes? (programBytes.extract 4 36)
    | throw (IO.userError "Invalid ProgramData key")
  let some clock := ClockSysvar.decode clockRaw
    | throw (IO.userError "Invalid clock")
  let some rent := RentSysvar.decode rentRaw
    | throw (IO.userError "Invalid rent")
  let some rewards := EpochRewardsSysvar.decode epochRewardsRaw
    | throw (IO.userError "Invalid epoch rewards")
  unless clock.slot == historicalSlot && clock.epoch == 1099 &&
      !rewards.active && historicalFeatures.meetsBaseline do
    throw (IO.userError "Unexpected fixture feature/clock/reward profile")
  let program : Account :=
    { lamports := 1, owner := Pubkey.bpfLoaderUpgradeable, executable := true, data := programBytes }
  let pdAccount : Account :=
    { lamports := 1, owner := Pubkey.bpfLoaderUpgradeable, executable := false, data := programData }
  let stakeAccount : Account :=
    { lamports := 2002282880, owner := Pubkey.stakeProgram, executable := false, data := stake }
  let authority : Account :=
    { lamports := 1000000000, owner := Pubkey.systemProgram, executable := false, data := ByteArray.empty }
  let t : TxnCtx :=
    { keys := #[Pubkey.stakeProgram, key 1, key 2]
      accounts := #[program, stakeAccount, authority], txnInstrData := #[ixData] }
  let env : ExecEnv :=
    { features := historicalFeatures, slot := clock.slot, epochStakes := .unavailable
      executables := #[(pd, pdAccount)]
      sysvars := { clockEntry := some ⟨clock, clockRaw⟩
                   rentEntry := some ⟨rent, rentRaw⟩
                   epochRewardsEntry := some ⟨rewards, epochRewardsRaw⟩ } }
  runCase dir "authorized" env t ixData true
  runCase dir "unsigned" env t ixData false

end ThusDeactivate

def main := ThusDeactivate.main
