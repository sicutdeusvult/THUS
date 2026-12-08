import Solanalib.Runtime
import Solanalib.Contracts
import Solanalib.Specs.PinocchioToken
import SolanalibTest.Examples.CheckedTransfer

/-! Isolated compatibility probe, not a proof of THUS's deployed contracts.
The checked transfer example is upstream's own model-level theorem. Checking its
axioms tests the dependency boundary; it is not evidence that THUS has connected
its own fee/curve models to Solanalib yet. -/
#check SolanalibTest.Examples.CheckedTransfer.checked_transfer
#print axioms SolanalibTest.Examples.CheckedTransfer.checked_transfer
#check SolanalibTest.Examples.CheckedTransfer.missing_signature_rejected
#print axioms SolanalibTest.Examples.CheckedTransfer.missing_signature_rejected
