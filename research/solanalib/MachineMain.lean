import ThusMachine

open Solanalib.Runtime

private def amount (s : String) : Option Nat :=
  if s.isEmpty || s.length > 39 then none else s.toNat?

private def u64Amount (s : String) : Option Nat := do
  let n ← amount s
  if n < U64_LIMIT then some n else none

private def flag (s : String) : Option Bool :=
  match s with
  | "0" => some false
  | "1" => some true
  | _ => none

private def answer (ok : Bool) : IO UInt32 := do
  IO.println (if ok then "{\"ok\":true,\"scope\":\"supplied numeric witness only\"}" else
    "{\"ok\":false,\"scope\":\"supplied numeric witness only\"}")
  return if ok then 0 else 1

private def usage : IO UInt32 := do
  IO.eprintln "THUS Machine 0.1.0 — offline Solanalib research"
  IO.eprintln "thus-machine version | identity"
  IO.eprintln "thus-machine conserve <before> <after>"
  IO.eprintln "thus-machine graduation <raised> <platform> <meteora> <locked>"
  IO.eprintln "thus-machine fee-check <gross> <bps> <net> <trading> <protocol> <referral> <named:0|1>"
  IO.eprintln "thus-machine transfer <source> <destination> <amount> <signed:0|1> <sourceWritable:0|1> <destinationWritable:0|1>"
  IO.eprintln "Decimal integers only; transfer and fee amounts must fit u64. Synthetic instruction flags, not cryptographic signatures."
  return 2

private def errorCode (e : InstrError) : String :=
  match e with
  | .MissingRequiredSignature => "missing-signature-flag"
  | .ReadonlyLamportChange => "readonly-account"
  | .ArithmeticOverflow => "arithmetic-overflow"
  | .Custom 1 => "insufficient-funds"
  | _ => "other-modeled-instruction-error"

private def transferReport (sourceBalance destinationBalance count : Nat)
    (signed sw dw : Bool) : IO UInt32 := do
  let before := ThusMachine.transferState sourceBalance destinationBalance
  match ThusMachine.modeledTransfer sourceBalance destinationBalance count signed sw dw with
  | .error e =>
    IO.println ("{\"ok\":false,\"scope\":\"modeled System instruction only\",\"error\":\"" ++
      errorCode e ++ "\"}")
    return 1
  | .ok after =>
    let conserved := ThusMachine.checkConservation before.lamportSum after.lamportSum
    let ok := if conserved then "true" else "false"
    IO.println ("{\"ok\":" ++ ok ++ ",\"scope\":\"modeled System instruction only\"" ++
      ",\"sourceBefore\":\"" ++ toString sourceBalance ++ "\"" ++
      ",\"destinationBefore\":\"" ++ toString destinationBalance ++ "\"" ++
      ",\"sourceAfter\":\"" ++ toString (after.acct 0).lamports ++ "\"" ++
      ",\"destinationAfter\":\"" ++ toString (after.acct 1).lamports ++ "\"" ++
      ",\"totalBefore\":\"" ++ toString before.lamportSum ++ "\"" ++
      ",\"totalAfter\":\"" ++ toString after.lamportSum ++ "\"" ++
      ",\"conserved\":" ++ ok ++ "}")
    return if conserved then 0 else 1

def main (args : List String) : IO UInt32 := do
  match args with
  | ["version"] =>
    IO.println "THUS Machine 0.1.0 (Solanalib research; no live execution)"
    return 0
  | ["identity"] =>
    IO.println "{\"name\":\"thus-machine\",\"version\":\"0.1.0\",\"requiredToolchain\":\"leanprover/lean4:v4.34.0\",\"solanalibCommit\":\"06f9e500a973055139810516bd23f39697799794\",\"scope\":\"offline modeled instructions and numeric witnesses\"}"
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
  | ["fee-check", g, b, n, t, p, r, f] =>
    match u64Amount g, u64Amount b, u64Amount n, u64Amount t, u64Amount p, u64Amount r, flag f with
    | some gross, some bps, some net, some trading, some protocol, some referral, some named =>
      answer (ThusMachine.checkFee gross bps net trading protocol referral named)
    | _, _, _, _, _, _, _ => usage
  | ["transfer", s, d, a, f, sw, dw] =>
    match u64Amount s, u64Amount d, u64Amount a, flag f, flag sw, flag dw with
    | some sourceBalance, some destinationBalance, some count, some signed, some sourceWritable, some destinationWritable =>
      transferReport sourceBalance destinationBalance count signed sourceWritable destinationWritable
    | _, _, _, _, _, _ => usage
  | _ => usage
