import ThusKernelReplay
import ThusHistoricalFeatures

/-! Executable loader observation, distinct from the closed kernel examples.
No actual Stake instruction is executed here. The exact captured bytes are
checked by the outer driver; the runtime feature profile is historical. -/
open Svm ThusReplay

def main (args : List String) : IO Unit := do
  let [elfPath, outPath] := args
    | throw (IO.userError "Usage: ThusLoadStake <pinned ELF> <new output directory>")
  let elf ← IO.FS.readBinFile (System.FilePath.mk elfPath)
  unless elf.size == 212056 do
    throw (IO.userError "Unexpected ELF length")
  unless historicalFeatures.meetsBaseline do
    throw (IO.userError "Historical features do not meet the modeled baseline")
  -- A synthetic loader account containing the already identified exact ELF
  -- region, rather than a claim about a historical account balance.
  let account : Account :=
    { data := elf, lamports := 1, owner := Pubkey.bpfLoader, executable := true }
  let some ready := readyProgram historicalFeatures account
    | throw (IO.userError "Reference SVM loader/verifier rejected the pinned Stake ELF")
  let l := ready.loaded
  let p := ready.program
  unless l.textSz == 8 * l.textCnt && l.textCnt == p.text.size &&
      p.entryPc < p.text.size do
    throw (IO.userError "Invalid loaded text extent or entrypoint")
  let out := System.FilePath.mk outPath
  IO.FS.writeBinFile (out / "loaded-image.bin") l.image
  IO.FS.writeFile (out / "loaded-words.json")
    ("[" ++ String.intercalate "," (p.text.toList.map fun w => "\"" ++ toString w.toNat ++ "\"") ++ "]\n")
  IO.FS.writeFile (out / "loader-result.json")
    ("{\"schema\":\"thus-svm-loader-v1\",\"featureSlot\":" ++ toString historicalSlot ++
      ",\"activeFeatures\":" ++ toString historicalActive.length ++
      ",\"elfBytes\":" ++ toString elf.size ++
      ",\"sbpfVersion\":" ++ toString l.version.toNat ++
      ",\"imageBytes\":" ++ toString l.image.size ++
      ",\"textAt\":" ++ toString l.textAt ++
      ",\"textBytes\":" ++ toString l.textSz ++
      ",\"textWords\":" ++ toString p.text.size ++
      ",\"entryPc\":" ++ toString p.entryPc ++
      ",\"verifierAccepted\":true,\"stakeInstructionExecuted\":false,\"kernelElfExecution\":false}\n")
  IO.println s!"Stake ELF loaded and verified under historical feature slot {historicalSlot}; {p.text.size} instruction words."
