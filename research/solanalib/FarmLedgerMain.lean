import ThusFarmLedger

open Solanalib.Runtime
open ThusFarmLedger

private def number (s : String) : Option Nat := do
  if s.isEmpty || s.length > 20 then none else
    let n ← s.toNat?
    if n < U64_LIMIT then some n else none

private def flag (s : String) : Option Bool :=
  match s with
  | "0" => some false
  | "1" => some true
  | _ => none

inductive Action where
  | funding (amount : Nat)
  | advanceTo (nextSlot : Nat)
  | put (owner amount : Nat) (signed : Bool)
  | redeem (owner id : Nat) (signed : Bool)

private def parseAction (s : String) : Option Action :=
  match s.splitOn ":" with
  | ["fund", a] => return .funding (← number a)
  | ["time", a] => return .advanceTo (← number a)
  | ["deposit", a, b, f] => return .put (← number a) (← number b) (← flag f)
  | ["exit", a, b, f] => return .redeem (← number a) (← number b) (← flag f)
  | _ => none

private def field (name : String) (n : Nat) : String :=
  "\"" ++ name ++ "\":\"" ++ toString n ++ "\""

private def entryText (s : Ledger) (p : Option Entry) : String :=
  match p with
  | none => "null"
  | some p => "{" ++ String.intercalate "," [
    field "owner" p.ownerId, field "principal" p.principal,
    field "opened" p.openedSlot, field "reserved" (reserved s.terms p)] ++ "}"

private def snapshot (s : Ledger) : String :=
  "{" ++ String.intercalate "," [
    field "slot" s.slot,
    field "principalBalance" s.principalBalance,
    field "rewardBalance" s.rewardBalance,
    field "freeRewards" s.freeRewards,
    field "reservedRewards" (claims (reserved s.terms) s.book),
    field "principalClaims" (claims Entry.principal s.book),
    field "fundedRewards" s.fundedRewards,
    field "paidRewards" s.paidRewards,
    field "nextId" s.book.length,
    "\"book\":[" ++ String.intercalate "," (s.book.map (entryText s)) ++ "]"] ++ "}"

private def applyAction (s : Ledger) (action : Action) : Option (Ledger × String) :=
  match action with
  | .funding amount =>
    (fund s amount).map fun next =>
      (next, "{\"kind\":\"fund\"," ++ field "amount" amount ++ "}")
  | .advanceTo nextSlot => do
    let next ← advance s nextSlot
    return (next, "{\"kind\":\"time\"," ++ field "slot" nextSlot ++ "}")
  | .put owner amount signed => do
    let next ← deposit s signed owner amount
    return (next, "{\"kind\":\"deposit\"," ++ field "id" s.book.length ++
      "," ++ field "owner" owner ++ "," ++ field "principal" amount ++
      "," ++ field "reserved" (reserved s.terms (newEntry s owner amount)) ++ "}")
  | .redeem owner id signed => do
    let (pay, next) ← withdraw s signed id owner
    return (next, "{\"kind\":\"exit\"," ++ field "id" id ++ "," ++ field "owner" owner ++
      "," ++ field "principal" pay.principal ++ "," ++ field "reward" pay.reward ++ "}")

private def usage : IO UInt32 := do
  IO.eprintln "thus-farm-ledger identity | replay <start> <end> <rateNumerator> <rateDenominator> <budget> [actions...]"
  IO.eprintln "Actions: fund:amount | time:slot | deposit:owner:amount:signed | exit:owner:id:signed (max 64)"
  IO.eprintln "Synthetic owner IDs, abstract signer flags 0/1, raw integers. No wallets or transactions."
  return 2

private def jsonHeader : String :=
  "{\"schema\":\"thus-farm-ledger-v1\",\"scope\":\"offline modeled multi-position farm ledger\",\"committed\":false,"

private def runActions (s : Ledger) (index : Nat) (trace : List String) :
    List Action → IO UInt32
  | [] => do
    IO.println (jsonHeader ++ "\"ok\":true,\"trace\":[" ++ String.intercalate "," trace ++
      "],\"final\":" ++ snapshot s ++ "}")
    return 0
  | action :: rest =>
    match applyAction s action with
    | none => do
      IO.println (jsonHeader ++ "\"ok\":false,\"failedStep\":" ++ toString index ++
        ",\"reason\":\"rejected-action\",\"trace\":[" ++ String.intercalate "," trace ++
        "],\"stateBeforeFailure\":" ++ snapshot s ++ "}")
      return 1
    | some (next, event) =>
      if Valid next then
        runActions next (index + 1) (trace ++ ["{\"event\":" ++ event ++ ",\"state\":" ++ snapshot next ++ "}"]) rest
      else do
        IO.println (jsonHeader ++ "\"ok\":false,\"failedStep\":" ++ toString index ++
          ",\"reason\":\"internal-accounting-failure\"}")
        return 1

def main (args : List String) : IO UInt32 := do
  match args with
  | ["identity"] =>
    IO.println "{\"name\":\"thus-farm-ledger\",\"version\":\"0.1.0-dev.1\",\"scope\":\"offline modeled multi-position farm ledger\"}"
    return 0
  | "replay" :: a :: b :: c :: d :: e :: raw =>
    if raw.length > 64 then usage else
      match number a, number b, number c, number d, number e, raw.mapM parseAction with
      | some startSlot, some finishSlot, some num, some den, some budget, some actions =>
        if startSlot < finishSlot ∧ 0 < den then
          runActions (initial ⟨startSlot, finishSlot, num, den⟩ budget) 0 [] actions
        else usage
      | _, _, _, _, _, _ => usage
  | _ => usage
