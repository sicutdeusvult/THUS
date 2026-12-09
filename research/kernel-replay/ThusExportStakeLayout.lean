import Svm.Exec
import ThusHistoricalFeatures

/-! Export loader metadata only after the actual captured ProgramData bytes
have been accepted by the pinned model and the previously recorded loaded
image has been reproduced. This is executable linkage, not kernel reduction. -/
open Svm ThusReplay

def main (args : List String) : IO Unit := do
  let [path, destination] := args
    | throw (IO.userError "Usage: ThusExportStakeLayout <SVM evidence> <layout.json>")
  let dir := System.FilePath.mk path
  let pd ← IO.FS.readBinFile (dir / "programdata-before.bin")
  let image ← IO.FS.readBinFile (dir / "loaded-image.bin")
  let account : Account :=
    { lamports := 1, data := pd, owner := Pubkey.bpfLoaderUpgradeable, executable := false }
  let some rp := readyProgram historicalFeatures account
    | throw (IO.userError "Captured ProgramData loader failed")
  let l := rp.loaded
  unless pd.size == 212101 && l.image == image && l.version == .v0 &&
      l.textCnt == 23367 && l.entryPc == 9776 &&
      l.textSz == 8 * l.textCnt do
    throw (IO.userError "Loaded layout differs from accepted evidence")
  let targets := "[" ++ String.intercalate "," (l.calldests.map toString) ++ "]"
  IO.FS.writeFile (System.FilePath.mk destination)
    ("{\"schema\":1,\"version\":" ++ toString l.version.toNat ++
      ",\"rodataSz\":" ++ toString l.rodataSz ++ ",\"textAt\":" ++ toString l.textAt ++
      ",\"textOff\":" ++ toString l.textOff ++ ",\"textCnt\":" ++ toString l.textCnt ++
      ",\"textSz\":" ++ toString l.textSz ++ ",\"entryPc\":" ++ toString l.entryPc ++
      ",\"calldests\":" ++ targets ++ "}\n")
