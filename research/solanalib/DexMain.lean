import ThusDex
open Solanalib.Runtime
open ThusDex

private def amount (s : String) : Option Nat := do
  if s.isEmpty || s.length > 20 then none else
    let n ← s.toNat?
    if n < U64_LIMIT then some n else none

private def field (name : String) (n : Nat) : String :=
  "\"" ++ name ++ "\":\"" ++ toString n ++ "\""

private def success (values : List (String × Nat)) : IO UInt32 := do
  IO.println ("{\"ok\":true,\"scope\":\"hypothetical constant-product pool\"," ++
    String.intercalate "," (values.map fun p => field p.1 p.2) ++ "}")
  return 0

private def reject (reason : String) : IO UInt32 := do
  IO.println ("{\"ok\":false,\"scope\":\"hypothetical constant-product pool\",\"reason\":\"" ++ reason ++ "\"}")
  return 1

private def usage : IO UInt32 := do
  IO.eprintln "thus-dex identity | quote <reserveX> <reserveY> <gross> <bps> <minOut> | redeem <reserveX> <reserveY> <shares> <totalShares>"
  IO.eprintln "Offline hypothetical pool only. Decimal u64 inputs. No trades, live prices or wallet operations."
  return 2

def main (args : List String) : IO UInt32 := do
  match args with
  | ["identity"] =>
    IO.println "{\"name\":\"thus-dex\",\"version\":\"0.1.0\",\"scope\":\"hypothetical constant-product pool\"}"
    return 0
  | ["quote", x, y, g, b, m] =>
    match amount x, amount y, amount g, amount b, amount m with
    | some rx, some ry, some gross, some bps, some minOut =>
      match swapQuote rx ry gross bps minOut with
      | none => reject "inadmissible-swap"
      | some q =>
        success [("fee",q.fee),("net",q.net),("output",q.output),
          ("reserveX",q.reserveX),("reserveY",q.reserveY),
          ("kBefore",rx*ry),("kAfter",q.reserveX*q.reserveY)]
    | _, _, _, _, _ => usage
  | ["redeem", x, y, s, t] =>
    match amount x, amount y, amount s, amount t with
    | some rx, some ry, some shares, some total =>
      match redeemQuote rx ry shares total with
      | none => reject "inadmissible-redemption"
      | some (a,b) => success [("amountX",a),("amountY",b),("reserveX",rx-a),("reserveY",ry-b),("remainingShares",total-shares)]
    | _, _, _, _ => usage
  | _ => usage
