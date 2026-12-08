import Thus
open Thus

/-- Legacy Sample (LGCY), as stated. -/
def launch : Launch :=
  { name := "Legacy Sample",
    ticker := "LGCY",
    tax := 300,
    shield := 10,
    guard := 0,
    shares := [1],
    creatorSide := 8000,
    openCap := 50000000000,
    gradCap := 450000000000,
    raiseFee := 0 }

/-- Stated: the definition meets everything the modules' theorems ask. -/
theorem stated : launch.Valid := by decide

/-- Proven, thus: every promise holds for this launch. -/
theorem proven : Promises launch := thus launch stated

/-- Fit for the chain as it is: one wallet paid, no Guard, a creator's side in whole percent. -/
theorem onchain : launch.OnChain := by decide

/-- Thus the pool it is written into is what was stated. -/
theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain

#print axioms proven
#print axioms proven_onchain
