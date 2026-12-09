import ThusSimulator

open Solanalib.Runtime
open ThusSimulator

private def amount (s : String) : Option Nat := do
  if s.isEmpty || s.length > 20 then none else
    let n ← s.toNat?
    if n < U64_LIMIT then some n else none

private def flag (s : String) : Option Bool :=
  match s with
  | "0" => some false
  | "1" => some true
  | _ => none

private def parseStep (s : String) : Option TransferStep :=
  match s.splitOn ":" with
  | [direction, value, signer, sw, dw] => do
    let reverse ← if direction == "A" then some false else if direction == "B" then some true else none
    let n ← amount value
    let signed ← flag signer
    let sourceWritable ← flag sw
    let destinationWritable ← flag dw
    return ⟨reverse, n, signed, sourceWritable, destinationWritable⟩
  | _ => none

private def errorCode (e : InstrError) : String :=
  match e with
  | .MissingRequiredSignature => "missing-signature-flag"
  | .ReadonlyLamportChange => "readonly-account"
  | .ArithmeticOverflow => "arithmetic-overflow"
  | .Custom 1 => "insufficient-funds"
  | _ => "other-modeled-instruction-error"

private def snapshot (state : TxState) : String :=
  "{\"a\":\"" ++ toString (state.acct 0).lamports ++
  "\",\"b\":\"" ++ toString (state.acct 1).lamports ++
  "\",\"total\":\"" ++ toString state.lamportSum ++ "\"}"

private def usage : IO UInt32 := do
  IO.eprintln "thus-simulator identity | replay <balanceA> <balanceB> [<A|B:amount:signed:sourceWritable:destinationWritable> ...]"
  IO.eprintln "Maximum 64 steps. Decimal u64 balances and amounts; flags 0 or 1. Synthetic System instructions only."
  return 2

private def report (a b : Nat) (steps : List TransferStep) : IO UInt32 := do
  let before := ThusMachine.transferState a b
  let jsonHeader := "{\"schema\":\"thus-simulator-v1\",\"scope\":\"synthetic System instruction replay\","
  match replayAt before 0 steps with
  | .error (index, e) =>
    let retained := visibleFinal before steps
    IO.println (jsonHeader ++ "\"ok\":false,\"failedStep\":" ++ toString index ++
      ",\"error\":\"" ++ errorCode e ++ "\",\"initial\":" ++ snapshot before ++
      ",\"retained\":" ++ snapshot retained ++ ",\"committed\":false}")
    return 1
  | .ok (trace, after) =>
    let valid := ThusMachine.checkConservation before.lamportSum after.lamportSum
    let ok := if valid then "true" else "false"
    IO.println (jsonHeader ++ "\"ok\":" ++ ok ++ ",\"initial\":" ++ snapshot before ++
      ",\"trace\":[" ++ String.intercalate "," (trace.map snapshot) ++
      "],\"final\":" ++ snapshot after ++ ",\"conserved\":" ++ ok ++
      ",\"committed\":false}")
    return if valid then 0 else 1

def main (args : List String) : IO UInt32 := do
  match args with
  | ["identity"] =>
    IO.println "{\"name\":\"thus-simulator\",\"version\":\"0.1.0\",\"solanalibCommit\":\"06f9e500a973055139810516bd23f39697799794\",\"scope\":\"offline modeled System instruction replay\"}"
    return 0
  | "replay" :: a :: b :: raw =>
    if raw.length > 64 then usage else
      match amount a, amount b, raw.mapM parseStep with
      | some left, some right, some steps => report left right steps
      | _, _, _ => usage
  | _ => usage
