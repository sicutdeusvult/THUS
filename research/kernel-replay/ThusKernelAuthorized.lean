import ThusStakeChainAuthorized

namespace ThusStakeKernel

/-- The original closed statement. The proof composes kernel-checked slices
of the paged interpreter, each transported to the unmodified reference
semantics; no native evaluation and no admitted axiom. -/
theorem kernel_authorized : witness true = true :=
  witness_of_run true Authorized.reserved Authorized.preLens Authorized.cp0 Authorized.final
    Authorized.init Authorized.run Authorized.finalOk

end ThusStakeKernel
