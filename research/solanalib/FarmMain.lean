import ThusFarm
open Solanalib.Runtime
open ThusFarm

private def amount (s : String) : Option Nat := do
  if s.isEmpty || s.length > 20 then none else
    let n ← s.toNat?
    if n < U64_LIMIT then some n else none

private def field (name : String) (n : Nat) : String :=
  "\"" ++ name ++ "\":\"" ++ toString n ++ "\""

private def success (values : List (String × Nat)) : IO UInt32 := do
  IO.println ("{\"ok\":true," ++ String.intercalate "," (values.map fun p => field p.1 p.2) ++ "}")
  return 0

private def reject (reason : String) : IO UInt32 := do
  IO.println ("{\"ok\":false,\"reason\":\"" ++ reason ++ "\"}")
  return 1

private def usage : IO UInt32 := do
  IO.eprintln "thus-farm identity | scenario <start> <end> <rateNum> <rateDen> <budget> <principal> <opened> <exitSlot> <owner> <caller> <nonce> <signed:0|1>"
  return 2

def main (args : List String) : IO UInt32 := do
  match args with
  | ["identity"] =>
    IO.println "{\"name\":\"thus-farm\",\"version\":\"0.1.0\",\"scope\":\"single-active-position accounting research\"}"
    return 0
  | "scenario" :: rest =>
    match rest.mapM amount with
    | some [start, finish, num, den, budget, principal, opened, slot, owner, caller, nonce, signed] =>
      if signed > 1 then usage else
        let c : Config := ⟨start, finish, num, den⟩
        let initial := if budget = 0 then some emptyVault else fund emptyVault budget
        match initial with
        | none => reject "fund"
        | some s =>
          match deposit c s true owner principal opened with
          | none => reject "deposit"
          | some active =>
            match exit c active (signed == 1) caller nonce slot with
            | none => reject "exit"
            | some out =>
              success [("reserved", committedDue active), ("freeAfterDeposit", active.freeRewards),
                ("principalPaid", out.principalPaid), ("rewardPaid", out.rewardPaid),
                ("principalBalance", out.after.principalBalance),
                ("rewardBalance", out.after.rewardBalance), ("freeRewards", out.after.freeRewards),
                ("nextNonce", out.after.nextNonce),
                ("replayRejected", if (exit c out.after true owner nonce slot).isNone then 1 else 0)]
    | _ => usage
  | _ => usage
