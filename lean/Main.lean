/-
THUS · the kernel program: `thus-kernel`.

It is compiled from the same definitions the theorems are about. Given a launch, it answers whether the launch is stated
well (`Launch.Valid`, worked out by its own `Decidable` instance), what goes on chain for it (`plan`), what a trade pays, and
the launch's certificate: a Lean file that anyone can hand to Lean to have the kernel check this one launch.

  thus-kernel menu        the menus and the constants, as JSON
  thus-kernel check       reads a launch from standard input, one `key value` a line, and answers in JSON
  thus-kernel version     the versions

A launch, as `check` reads it:

  name Sample Coin
  ticker SMPL
  tax 100
  shield 20
  guard 200
  share 8000
  share 2000
  creator_side 8000
  open_cap 50000000000
  grad_cap 450000000000
  raise_fee 0
  chain 1
  amount 1000000000

`chain 1` asks for a launch that goes on chain as it is: it must also be `Launch.OnChain`, and its certificate carries the
theorems of the pool it is written into.
-/
import Thus
open Thus

namespace Kernel

def version : String := "0.2.0"

/-! JSON, by hand: the program imports nothing but the theorems' own library. -/

def hexDigit (n : Nat) : Char := if n < 10 then Char.ofNat (48 + n) else Char.ofNat (87 + n)

def escape (s : String) : String :=
  s.foldl (fun acc c =>
    if c == '"' then acc ++ "\\\"" else if c == '\\' then acc ++ "\\\\"
    else if c == '\n' then acc ++ "\\n" else if c == '\r' then acc ++ "\\r" else if c == '\t' then acc ++ "\\t"
    else if c.toNat < 32 then acc ++ "\\u00" ++ String.singleton (hexDigit (c.toNat / 16)) ++ String.singleton (hexDigit (c.toNat % 16))
    else acc.push c) ""

def str (s : String) : String := "\"" ++ escape s ++ "\""
def bool (b : Bool) : String := if b then "true" else "false"
def nat (n : Nat) : String := toString n
def arr (xs : List String) : String := "[" ++ ",".intercalate xs ++ "]"
def nats (xs : List Nat) : String := arr (xs.map nat)
def obj (fields : List (String × String)) : String :=
  "{" ++ ",".intercalate (fields.map fun (k, v) => str k ++ ":" ++ v) ++ "}"

/-- A string as Lean reads it back. -/
def leanString (s : String) : String :=
  "\"" ++ s.foldl (fun acc c => if c == '"' then acc ++ "\\\"" else if c == '\\' then acc ++ "\\\\" else acc.push c) "" ++ "\""

def leanList (xs : List Nat) : String := "[" ++ ", ".intercalate (xs.map toString) ++ "]"

/-! What `check` was handed. -/

structure Input where
  name : String := ""
  ticker : String := ""
  tax : Nat := 0
  shield : Nat := 0
  guard : Nat := 0
  shares : List Nat := []
  creatorSide : Nat := 8000
  openCap : Nat := 50000000000
  gradCap : Nat := 450000000000
  raiseFee : Nat := 0
  chain : Bool := false
  amount : Nat := 1000000000
  problems : List String := []

/-- A whole number of at most 15 digits, or nothing. -/
def number (s : String) : Option Nat :=
  if s.isEmpty || s.length > 15 || !s.all Char.isDigit then none else s.toNat?

def Input.read (i : Input) (line : String) : Input :=
  let line := line.trimAsciiEnd.copy
  if line.isEmpty then i else
  match line.splitOn " " with
  | [] => i
  | key :: rest =>
    let value := (" ".intercalate rest).trimAscii.copy
    let num (set : Nat → Input) : Input :=
      match number value with
      | some n => set n
      | none => { i with problems := i.problems ++ [key ++ " is not a whole number"] }
    match key with
    | "name" => { i with name := value }
    | "ticker" => { i with ticker := value }
    | "tax" => num fun n => { i with tax := n }
    | "shield" => num fun n => { i with shield := n }
    | "guard" => num fun n => { i with guard := n }
    | "share" => num fun n => { i with shares := i.shares ++ [n] }
    | "creator_side" => num fun n => { i with creatorSide := n }
    | "open_cap" => num fun n => { i with openCap := n }
    | "grad_cap" => num fun n => { i with gradCap := n }
    | "raise_fee" => num fun n => { i with raiseFee := n }
    | "chain" => num fun n => { i with chain := n != 0 }
    | "amount" => num fun n => { i with amount := n }
    | _ => { i with problems := i.problems ++ ["unknown line: " ++ key] }

/-- A name is 1 to 32 characters that fit in 32 bytes (what a coin's record on chain holds), none of them a control character,
a quote or a slash: whatever it holds, it cannot end the comment or the string the certificate writes it in. -/
def nameOk (s : String) : Bool :=
  0 < s.length && s.length ≤ 32 && s.utf8ByteSize ≤ 32 &&
  s.all (fun c => 32 ≤ c.toNat && c != '"' && c != '\\' && c != '/' && c.toNat != 127)

/-- A ticker is 2 to 10 capital letters and digits. -/
def tickerOk (s : String) : Bool := 2 ≤ s.length && s.length ≤ 10 && s.all (fun c => c.isUpper || c.isDigit)

def Input.launch (i : Input) : Launch :=
  { name := i.name, ticker := i.ticker, tax := i.tax, shield := i.shield, guard := i.guard,
    shares := if i.shares.isEmpty then [1] else i.shares, creatorSide := i.creatorSide,
    openCap := i.openCap, gradCap := i.gradCap, raiseFee := i.raiseFee }

/-- The certificate of a launch: three definitions on top of the library, and two more for a launch that goes on chain. Lean
checks it in a fraction of a second. -/
def certificate (l : Launch) (chain : Bool) : String :=
  "import Thus\nopen Thus\n\n"
  ++ "/-- " ++ l.name ++ " (" ++ l.ticker ++ "), as stated. -/\n"
  ++ "def launch : Launch :=\n"
  ++ "  { name := " ++ leanString l.name ++ ",\n"
  ++ "    ticker := " ++ leanString l.ticker ++ ",\n"
  ++ "    tax := " ++ toString l.tax ++ ",\n"
  ++ "    shield := " ++ toString l.shield ++ ",\n"
  ++ "    guard := " ++ toString l.guard ++ ",\n"
  ++ "    shares := " ++ leanList l.shares ++ ",\n"
  ++ "    creatorSide := " ++ toString l.creatorSide ++ ",\n"
  ++ "    openCap := " ++ toString l.openCap ++ ",\n"
  ++ "    gradCap := " ++ toString l.gradCap ++ ",\n"
  ++ "    raiseFee := " ++ toString l.raiseFee ++ " }\n\n"
  ++ "/-- Stated: the definition meets everything the modules' theorems ask. -/\n"
  ++ "theorem stated : launch.Valid := by decide\n\n"
  ++ "/-- Proven, thus: every promise holds for this launch. -/\n"
  ++ "theorem proven : Promises launch := thus launch stated\n\n"
  ++ (if chain then
      "/-- Fit for the chain as it is: one wallet paid, no Guard, a creator's side in whole percent. -/\n"
      ++ "theorem onchain : launch.OnChain := by decide\n\n"
      ++ "/-- Thus the pool it is written into is what was stated. -/\n"
      ++ "theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain\n\n"
      ++ "#print axioms proven\n#print axioms proven_onchain\n"
    else "#print axioms proven\n")

/-- What a trade of `amount` pays when the schedule holds `numerator`, and where the fee goes. -/
def trade (l : Launch) (amount numerator : Nat) : String :=
  let fee := Fee.ofNumerator amount numerator
  let claim := Fee.tradingOf fee
  let creator := Shares.creatorSide claim l.creatorSide
  obj [("numerator", nat numerator), ("fee", nat fee), ("net", nat (amount - fee)),
    ("protocol", nat (Fee.protocolOf fee)), ("referralMost", nat (Fee.referralOf fee)), ("claim", nat claim),
    ("creatorSide", nat creator), ("platformSide", nat (Shares.platformSide claim l.creatorSide)),
    ("payouts", nats ((List.range l.count).map (Shares.payout creator l.share l.count)))]

def versions : List (String × String) :=
  [("name", str "thus-kernel"), ("version", str version), ("lean", str Lean.versionString)]

def menuJson : String :=
  obj [("kernel", obj versions), ("block0Bps", nat Block0.bps), ("supply", nat supply), ("supplyRaw", nat supplyRaw),
    ("decimals", nat 6), ("taxMenu", nats taxMenu), ("shieldMenu", nats shieldMenu), ("guardMenu", nats guardMenu),
    ("maxWallets", nat maxWallets), ("creatorSideDefault", nat 8000), ("maxRaiseFee", nat maxRaiseFee),
    ("openCapDefault", nat 50000000000), ("gradCapDefault", nat 450000000000),
    ("onChain", obj [("maxWallets", nat 1), ("guardMenu", nats [0]), ("creatorSideStep", nat 100)]),
    ("shields", arr (Shield.menu.map fun s =>
      obj [("tax", nat s.tax), ("minutes", nat s.periods), ("cliff", nat s.cliff), ("reduction", nat s.reduction)]))]

def checkJson (i : Input) : String :=
  let l := i.launch
  let p := plan l
  let named := nameOk l.name && tickerOk l.ticker
  let onchain := decide l.OnChain
  let problems := i.problems
    ++ (if nameOk l.name then [] else ["the name must be 1 to 32 characters that fit in 32 bytes, without quotes or slashes"])
    ++ (if tickerOk l.ticker then [] else ["the ticker must be 2 to 10 capital letters and digits"])
    ++ (if i.shares.isEmpty then ["a launch needs at least one share line"] else [])
    ++ (if i.chain && l.count != 1 then ["on chain the pool pays one wallet, the creator's: state one share"] else [])
    ++ (if i.chain && l.guard != 0 then ["the Guard is a model, not a program on chain yet: launch without one"] else [])
    ++ (if i.chain && l.creatorSide % 100 != 0 then ["on chain the creator's side is a whole percent"] else [])
  let valid := decide l.Valid
  let ok := valid && named && problems.isEmpty && (!i.chain || onchain)
  let conditions := arr [
    obj [("id", str "tax"), ("ok", bool (decide (l.tax ∈ taxMenu)))],
    obj [("id", str "shield"), ("ok", bool (decide (l.shield ∈ shieldMenu)))],
    obj [("id", str "guard"), ("ok", bool (decide (l.guard ∈ guardMenu)))],
    obj [("id", str "wallets"), ("ok", bool (decide (0 < l.count ∧ l.count ≤ maxWallets)))],
    obj [("id", str "weights"), ("ok", bool (decide (0 < sumTo l.weight l.count)))],
    obj [("id", str "everyone"), ("ok", bool (decide (∀ i, i < l.count → 0 < l.share i)))],
    obj [("id", str "sides"), ("ok", bool (decide (l.creatorSide ≤ 10000)))],
    obj [("id", str "curve"), ("ok", bool (decide (0 < l.openCap ∧ l.openCap < l.gradCap)))],
    obj [("id", str "raise"), ("ok", bool (decide (l.raiseFee ≤ maxRaiseFee)))]]
  let schedule := (List.range (p.periods + 1)).map p.feeAt
  let planJson := obj [("linear", bool p.linear), ("cliff", nat p.cliff), ("periods", nat p.periods),
    ("frequency", nat p.frequency), ("reduction", nat p.reduction), ("slotClock", bool p.slotClock),
    ("firstSwapAtMinFee", bool p.firstSwapAtMinFee), ("guardCap", nat p.guardCap), ("shares", nats p.shares),
    ("creatorFeePct", nat p.creatorFeePct), ("creatorLockedLp", nat p.creatorLockedLp),
    ("platformLockedLp", nat p.platformLockedLp), ("graduatedFee", nat p.graduatedFee), ("openCap", nat p.openCap),
    ("gradCap", nat p.gradCap), ("raiseFee", nat p.raiseFee), ("supplyRaw", nat p.supplyRaw),
    ("schedule", nats schedule)]
  obj ([("ok", bool ok), ("valid", bool valid), ("chain", bool i.chain), ("onchain", bool onchain), ("kernel", obj versions),
    ("launch", obj [("name", str l.name), ("ticker", str l.ticker), ("tax", nat l.tax), ("shield", nat l.shield),
      ("guard", nat l.guard), ("shares", nats l.shares), ("creatorSide", nat l.creatorSide),
      ("openCap", nat l.openCap), ("gradCap", nat l.gradCap), ("raiseFee", nat l.raiseFee)]),
    ("problems", arr (problems.map str)), ("conditions", conditions)]
    ++ (if ok then [("plan", planJson),
      ("preview", obj [("amount", nat i.amount), ("block0", trade l i.amount (p.feeAt 0)),
        ("settled", trade l i.amount (p.feeAt p.periods))]),
      ("certificate", str (certificate l i.chain))] else []))

def readInput : IO Input := do
  let stdin ← IO.getStdin
  let mut input : Input := {}
  for _ in [0:64] do
    let line ← stdin.getLine
    if line.isEmpty then break
    input := input.read line
  pure input

end Kernel

def main (args : List String) : IO UInt32 := do
  match args with
  | ["menu"] => IO.println Kernel.menuJson; pure 0
  | ["version"] => IO.println (Kernel.obj Kernel.versions); pure 0
  | ["check"] => do
    let input ← Kernel.readInput
    IO.println (Kernel.checkJson input)
    pure 0
  | _ => IO.eprintln "usage: thus-kernel menu | check | version"; pure 2
