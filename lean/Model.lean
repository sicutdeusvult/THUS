/-
THUS · the model program: `thus-model`.

It is compiled from the same definitions the theorems are about, like the kernel program, and it answers one thing: what
do those definitions say a trade pays? The random tests (scripts/fuzz.mjs) run trades through Meteora's own program on a
local chain, hand this program what each trade was, and compare its answer with what the program did, to the lamport.

It reads lines from standard input and answers each with one line:

  plan  <tax> <shield> <creatorSide> <openCap> <gradCap> <raiseFee>
        valid onchain linear cliff periods frequency reduction slotClock creatorFeePct creatorLockedLp platformLockedLp
        graduatedFee openCap gradCap raiseFee supplyRaw
  trade <tax> <shield> <creatorSide> <blocks> <seconds> <amount> <referral>
        period numerator fee trading protocol referral creator platform
  pool  <tax> <amount>
        numerator fee trading protocol
  raise <raised> <pct>
        poolPart raiseFee meteora locked
  version

`blocks` and `seconds` are how long ago the pool was made, by the chain's two clocks: the plan says which of them its
schedule counts in and how long a period is. `amount` is what the fee is charged on, in lamports. `referral` is 1 when
the trade names a referral account. A line it cannot read is answered `err` and a reason. Yes and no are 1 and 0.

Two things here are not in the library. The library does not speak of clocks: the period a moment falls in is the time
since the pool was made, divided by the length of a period (`periodOf`). And `Graduation` divides a raise in two, the
platform's part and the pool's, where Meteora's program takes a part of its own out of the pool's before it locks the
rest: 20 of every 10000, rounded down (`meteoraPart`). The tests hold both readings to the chain like everything else.
-/
import Thus
open Thus

namespace Model

def version : String := "0.1.0"

/-- A whole number of at most 30 digits, or nothing. -/
def number (s : String) : Option Nat :=
  if s.isEmpty || s.length > 30 || !s.all Char.isDigit then none else s.toNat?

def flag (b : Bool) : String := if b then "1" else "0"

def numbers (xs : List Nat) : String := " ".intercalate (xs.map toString)

/-- A launch with these numbers: one wallet paid, no Guard, as a coin on chain has it. -/
def launchOf (tax shield creatorSide openCap gradCap raiseFee : Nat) : Launch :=
  { name := "Model", ticker := "MODEL", tax := tax, shield := shield, guard := 0, shares := [1],
    creatorSide := creatorSide, openCap := openCap, gradCap := gradCap, raiseFee := raiseFee }

/-- The period a moment falls in: the time since the pool was made, in the clock the plan counts in, divided by the
length of a period. `Plan.feeAt` counts every period past the last as the last. -/
def periodOf (p : Plan) (blocks seconds : Nat) : Nat := (if p.slotClock then blocks else seconds) / p.frequency

/-- What Meteora's program keeps of the pool's part when a coin graduates: 0.2% of it, rounded down. The same share of the
coins that graduate goes with it. -/
def meteoraPart (pool : Nat) : Nat := pool * 20 / 10000

def answer (words : List String) : String :=
  match words with
  | ["version"] => "thus-model " ++ version ++ " " ++ Lean.versionString
  | "plan" :: rest =>
    match rest.mapM number with
    | some [tax, shield, side, openCap, gradCap, raise] =>
      let l := launchOf tax shield side openCap gradCap raise
      let p := plan l
      " ".intercalate [flag (decide l.Valid), flag (decide l.OnChain), flag p.linear, toString p.cliff,
        toString p.periods, toString p.frequency, toString p.reduction, flag p.slotClock, toString p.creatorFeePct,
        toString p.creatorLockedLp, toString p.platformLockedLp, toString p.graduatedFee, toString p.openCap,
        toString p.gradCap, toString p.raiseFee, toString p.supplyRaw]
    | _ => "err plan takes six whole numbers"
  | "trade" :: rest =>
    match rest.mapM number with
    | some [tax, shield, side, blocks, seconds, amount, referral] =>
      let l := launchOf tax shield side 50000000000 450000000000 0
      if !(decide l.Valid) then "err the launch is not stated well" else
      let p := plan l
      let period := periodOf p blocks seconds
      let numerator := p.feeAt period
      let fee := Fee.ofNumerator amount numerator
      let trading := Fee.tradingOf fee
      let ref := if referral = 0 then 0 else Fee.referralOf fee
      numbers [period, numerator, fee, trading, Fee.protocolOf fee - ref, ref,
        Shares.creatorSide trading l.creatorSide, Shares.platformSide trading l.creatorSide]
    | _ => "err trade takes seven whole numbers"
  | "pool" :: rest =>
    match rest.mapM number with
    | some [tax, amount] =>
      let fee := Fee.ofNumerator amount (tax * 100000)
      numbers [tax * 100000, fee, Fee.tradingOf fee, Fee.protocolOf fee]
    | _ => "err pool takes two whole numbers"
  | "raise" :: rest =>
    match rest.mapM number with
    | some [raised, pct] =>
      let pool := Graduation.poolPart raised pct
      numbers [pool, Graduation.raiseFee raised pct, meteoraPart pool, pool - meteoraPart pool]
    | _ => "err raise takes two whole numbers"
  | _ => "err the line starts with plan, trade, pool, raise or version"

end Model

partial def serve (stdin stdout : IO.FS.Stream) : IO Unit := do
  let raw ← stdin.getLine
  if raw.isEmpty then pure () else
    let l := raw.trimAsciiEnd.copy
    stdout.putStrLn (Model.answer ((l.splitOn " ").filter (fun w => !w.isEmpty)))
    serve stdin stdout

def main : IO UInt32 := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  serve stdin stdout
  stdout.flush
  pure 0
