# Write a launch

A launch is one Lean definition. The form on the [launch page](/launch) writes it for you as you type, and you can read it there at every step.

```lean
def launch : Launch :=
  { name := "Sample Coin",
    ticker := "SMPL",
    tax := 100,
    shield := 20,
    guard := 200,
    shares := [8000, 2000],
    creatorSide := 8000,
    openCap := 50000000000,
    gradCap := 450000000000,
    raiseFee := 0 }
```

## What you choose

| Field | What it is | What you can pick |
|---|---|---|
| `name` | The coin's name | 1 to 32 characters that fit in 32 bytes, without quotes or slashes |
| `ticker` | Its ticker | 2 to 10 capital letters and digits |
| `tax` | What every trade pays after the creation block, in basis points | 0.25%, 0.5%, 1%, 1.5%, 2%, 2.5%, 3%, 4%, 5% or 10% |
| `shield` | A fee that starts at 88% and falls to the tax, in minutes | Off, 10, 20 or 30 |
| `guard` | The most of the supply one wallet may hold on the curve, in basis points | Off, 1%, 2% or 5% |
| `shares` | The weights the creator side of the fee is split by | 1 to 8 wallets |

Some things are not yours to choose. Block 0 is always on at 88%. And four numbers are the site's own, the same for every coin on it and shown on every coin: `creatorSide`, the creator's part of the fees; `openCap` and `gradCap`, what the whole supply is worth where the curve opens and where the coin graduates, in lamports of SOL; and `raiseFee`, the platform's part of the raise at graduation, in percent.

## On chain

A coin that goes on chain must also be fit for the chain as it is today: one wallet is paid, there is no Guard, and the creator's side is a whole percent. In Lean that is `Launch.OnChain`. The Guard and a fee split between several wallets are proven as models and are not programs on chain yet, so the launch page of a site that is on chain does not offer them.

## Stated well

A definition is stated well when it meets everything the theorems ask of its numbers. In Lean that is `Launch.Valid`:

```lean
def Valid (l : Launch) : Prop :=
  l.tax ∈ taxMenu ∧ l.shield ∈ shieldMenu ∧ l.guard ∈ guardMenu ∧
  0 < l.count ∧ l.count ≤ maxWallets ∧ 0 < sumTo l.weight l.count ∧ (∀ i, i < l.count → 0 < l.share i) ∧
  l.creatorSide ≤ 10000 ∧ 0 < l.openCap ∧ l.openCap < l.gradCap ∧ l.raiseFee ≤ maxRaiseFee

def OnChain (l : Launch) : Prop :=
  l.count = 1 ∧ l.guard = 0 ∧ l.creatorSide % 100 = 0
```

Lean can work out a yes or a no for it, and that is all the check is.

## Checked

Press **Check with Lean**. The server hands your definition to the kernel program, which is compiled from the same Lean files as the theorems. It answers three things:

- whether the launch is stated well, and if not, which condition fails
- the plan: the numbers that go on chain for it, such as the fee schedule and the Guard's cap
- what a trade pays, in the creation block and after

## Launched

A launch that passes gets its certificate, a Lean file of three definitions:

```lean
theorem stated : launch.Valid := by decide

theorem proven : Promises launch := thus launch stated
```

A coin on chain carries two more:

```lean
theorem onchain : launch.OnChain := by decide

theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain
```

Anyone can hand that file to Lean. See [Check it yourself](/docs/verify).

In a preview the launch is then listed. On chain, the server builds one transaction from the plan, your wallet signs it, and the coin exists. See [On chain](/docs/chain).
