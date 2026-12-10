import ThusStakeChainUnsigned

namespace ThusStakeKernel

/-- The original closed statement. The proof composes kernel-checked slices
of the paged interpreter, each transported to the unmodified reference
semantics; no native evaluation and no admitted axiom. -/
theorem kernel_unsigned : witness false = true :=
  witness_of_run false Unsigned.reserved Unsigned.preLens Unsigned.cp0 Unsigned.final
    Unsigned.init Unsigned.run Unsigned.finalOk

end ThusStakeKernel
