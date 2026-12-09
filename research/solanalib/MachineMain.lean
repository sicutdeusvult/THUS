import ThusMachine

private def amount (s : String) : Option Nat :=
  if s.isEmpty || s.length > 39 then none else s.toNat?

private def answer (ok : Bool) : IO UInt32 := do
  IO.println (if ok then "{\"ok\":true,\"scope\":\"supplied numeric witness only\"}" else
    "{\"ok\":false,\"scope\":\"supplied numeric witness only\"}")
  return if ok then 0 else 1

private def usage : IO UInt32 := do
  IO.eprintln "thus-machine version | conserve <before> <after> | graduation <raised> <platform> <meteora> <locked> (decimal integers)"
  return 2

def main (args : List String) : IO UInt32 := do
  match args with
  | ["version"] =>
    IO.println "THUS Machine 0.1.0-dev.1 (Solanalib research; no live execution)"
    return 0
  | ["conserve", b, a] =>
    match amount b, amount a with
    | some before, some after => answer (ThusMachine.checkConservation before after)
    | _, _ => usage
  | ["graduation", r, p, m, l] =>
    match amount r, amount p, amount m, amount l with
    | some raised, some platform, some meteora, some locked =>
      answer (ThusMachine.checkGraduation raised platform meteora locked)
    | _, _, _, _ => usage
  | _ => usage
