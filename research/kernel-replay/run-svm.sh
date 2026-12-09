#!/usr/bin/env bash
# Independent internal research only; no linked executable is distributed.
set -euo pipefail
pin() {
  python3 - "$bundle/pins.json" "$1" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))[sys.argv[2]])
PY
}

if [[ "${1:-}" == --offline ]]; then
  shift
  bundle=$1; work=$2; out=$3; outer_net=$4
  test "$(id -u)" -ne 0
  test "$(readlink /proc/self/ns/net)" != "$outer_net"
  cd "$work/svm"
  test "$(cat lean-toolchain)" = "$(pin toolchain)"
  lean --version | tee "$out/lean-version.txt"
  lake --version | tee -a "$out/lean-version.txt"
  bash scripts/check_layers.sh
  # The upstream ExecAudit covers its registered compiler refinements.
  lake build Svm.Exec.Vm Svm.Exec.Loader Svm.Spec.Mainnet Svm.Test.ExecAudit | tee "$out/upstream-build.txt"
  python3 "$bundle/verify.py" features data/mainnet_features.json Svm/Spec/Features.lean \
    "$bundle/pins.json" ThusHistoricalFeatures.lean
  cp "$bundle/ThusKernelReplay.lean" "$bundle/ThusAudit.lean" "$bundle/ThusLoadStake.lean" .
  lib="$PWD/.lake/build/lib/lean"
  test -d "$lib"
  lake env lean -o "$lib/ThusHistoricalFeatures.olean" ThusHistoricalFeatures.lean
  lake env lean -o "$lib/ThusKernelReplay.olean" ThusKernelReplay.lean
  lake env leanchecker ThusKernelReplay
  lake env lean ThusAudit.lean | tee "$out/adapter-axioms.txt"
  python3 "$bundle/verify.py" audit "$out/adapter-axioms.txt" "$out/adapter-audit.json"
  lake env lean --run ThusLoadStake.lean "$bundle/observation/stake.so" "$out"
  python3 "$bundle/verify.py" loader "$out" "$bundle/pins.json" "$bundle/observation/identity.json"
  # Execute actual deployed code with a separately specified synthetic state.
  cp "$bundle/ThusDeactivate.lean" .
  python3 "$bundle/deactivate_fixture.py" prepare "$bundle/observation" "$bundle/pins.json" "$out"
  lake env lean --run ThusDeactivate.lean "$out"
  python3 "$bundle/deactivate_fixture.py" verify "$out"
  cp "$bundle/ThusDeactivate.lean" "$bundle/deactivate_fixture.py" "$out/"

  cp LICENSE "$out/UPSTREAM-LICENSE"
  cp data/mainnet_features.json "$out/feature-snapshot.json"
  cp ThusHistoricalFeatures.lean "$out/"
  cp "$bundle/ThusKernelReplay.lean" "$bundle/ThusAudit.lean" "$out/"
  cp "$bundle/pins.json" "$bundle/observation/identity.json" "$out/"
  git diff --exit-code
  printf '%s\n' "Upstream SVM: $(git rev-parse HEAD)" "Lean toolchain: $(pin toolchain)" \
    "ELF SHA-256: $(pin elfSha256)" "Historical feature slot: $(pin featureSlot)" \
    'Kernel proofs concern a synthetic three-word sBPF program; imported refinement theorems concern the model.' \
    'Captured Stake ELF loader verification and two compiled-model Deactivate cases; no Stake instruction replay in the kernel.' \
    'No private checkout, production credentials, network access during compilation/replay, or combined executable distribution.' > "$out/BUILD-INFO.txt"
  (cd "$out" && find . -maxdepth 1 -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt && sha256sum --check SHA256SUMS.txt)
  exit 0
fi

bundle=$1; work=$2; out=$3
mkdir -p "$work/home" "$out"
test "$(stat -c %s "$bundle/observation/stake.so")" -eq "$(pin elfBytes)"
printf '%s  %s\n' "$(pin elfSha256)" "$bundle/observation/stake.so" | sha256sum --check
mkdir "$work/svm"
git init -q "$work/svm"
git -C "$work/svm" -c core.hooksPath=/dev/null remote add origin "$(pin svmRepo)"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
  git -C "$work/svm" -c core.hooksPath=/dev/null fetch --depth=1 origin "$(pin svmCommit)"
git -C "$work/svm" -c core.hooksPath=/dev/null checkout --detach FETCH_HEAD
test "$(git -C "$work/svm" rev-parse HEAD)" = "$(pin svmCommit)"
test "$(cat "$work/svm/lean-toolchain")" = "$(pin toolchain)"
archive="$work/$(pin leanArchive)"
curl --fail --location --silent --show-error --retry 3 --proto '=https' --proto-redir '=https' \
  "https://github.com/leanprover/lean4-nightly/releases/download/nightly-2026-11-17/$(pin leanArchive)" -o "$archive"
test "$(stat -c %s "$archive")" -eq "$(pin leanArchiveBytes)"
printf '%s  %s\n' "$(pin leanArchiveSha256)" "$archive" | sha256sum --check
mkdir "$work/toolchain"
tar --zstd -xf "$archive" -C "$work/toolchain" --strip-components=1
rm "$archive"
test -x "$work/toolchain/bin/lean"
test -x "$work/toolchain/bin/leanchecker"
outer_net=$(readlink /proc/self/ns/net)
sudo -n unshare --net --setgid "$(id -g)" --setuid "$(id -u)" -- \
  env -i HOME="$work/home" PATH="$work/toolchain/bin:/usr/bin:/bin" LC_ALL=C \
  bash "$bundle/run-svm.sh" --offline "$bundle" "$work" "$out" "$outer_net"
