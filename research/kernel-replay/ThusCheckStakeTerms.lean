import ThusStakeKernelModel

/-! The executable linkage is kept outside the closed kernel proof. It
compares each generated literal against the files, including all loader
metadata and exact text words, and checks the preloaded and full reference
entrypoints on both fixture inputs. -/
open Svm ThusReplay ThusStakeKernel

deriving instance DecidableEq for Elf.Loaded

def main (args : List String) : IO Unit := do
  let [path] := args
    | throw (IO.userError "Usage: ThusCheckStakeTerms <SVM evidence>")
  let dir := System.FilePath.mk path
  for (name, value) in [
    ("program-before.bin",programBytes), ("programdata-before.bin",programDataBytes),
    ("stake-before.bin",stakeBefore), ("stake-expected.bin",stakeAfter),
    ("deactivate-instruction.bin",instructionBytes), ("clock-before.bin",clockBytes),
    ("rent-before.bin",rentBytes), ("epoch-rewards-before.bin",rewardsBytes),
    ("loaded-image.bin",loadedBytes)] do
    unless (← IO.FS.readBinFile (dir / name)) == value do
      throw (IO.userError s!"Generated literal differs: {name}")
  unless clock.encode == clockBytes && rent.encode == rentBytes &&
      rewards.encode == rewardsBytes && historicalFeatures.meetsBaseline do
    throw (IO.userError "Generated environment differs")
  unless (Pubkey.ofBytes? (programBytes.extract 4 36)).isSome do
    throw (IO.userError "Generated ProgramData key is invalid")
  let some rp := readyProgram historicalFeatures programDataAccount
    | throw (IO.userError "Exact ProgramData did not load")
  unless decide (rp.loaded = linkedLoaded) && rp.program.text == linkedWords &&
      linkedWords == linkedLoaded.textWords do
    throw (IO.userError "Generated loaded metadata or instruction words differ")
  for signed in [false,true] do
    unless witness signed &&
        checkOutcome signed (executeTopLevel fixtureEnv fixtureTxn (fixtureInstr signed) 200000 0) do
      throw (IO.userError s!"Executable linkage/outcome check failed: signer {signed}")
  IO.println "Executable link passed: exact term bytes, full loaded metadata/text, two preloaded/full entrypoint outcomes."
