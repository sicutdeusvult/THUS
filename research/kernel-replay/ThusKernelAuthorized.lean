import ThusStakeKernelModel

namespace ThusStakeKernel

-- A bounded resource experiment; no native certificate or admitted axiom.
set_option maxRecDepth 65536 in
set_option maxHeartbeats 20000000 in
theorem kernel_authorized : witness true = true := by
  decide +kernel

end ThusStakeKernel
