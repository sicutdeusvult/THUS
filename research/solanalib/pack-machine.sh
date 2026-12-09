#!/usr/bin/env bash
# Package the audited build. This is a checksum-bearing CI artifact, not a signed release.
set -euo pipefail
cd "$(dirname "$0")"
test "$(uname -s)" = Linux
test "$(uname -m)" = x86_64
test -s audit.txt
test -x .lake/build/bin/thus-machine
test -s lake-manifest.json
name=thus-machine-0.1.0-linux-x86_64
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
root="$work/$name"
mkdir -p "$root/bin" "$root/source" dist
install -m 755 .lake/build/bin/thus-machine "$root/bin/thus-machine"
for file in ThusMachine.lean MachineMain.lean ThusFarm.lean FarmMain.lean FarmAudit.lean check-farm.sh ThusFarmLedger.lean FarmLedgerMain.lean FarmLedgerAudit.lean check-farm-ledger.sh farm-ledger-differential.py FARM-LEDGER.md ThusDex.lean DexMain.lean DexAudit.lean check-dex.sh DEX-LAB.md ThusSimulator.lean SimulatorMain.lean SimulatorAudit.lean check-simulator.sh SIMULATOR.md ThusSolanaResearch.lean Audit.lean lakefile.lean lean-toolchain lake-manifest.json README.md check-machine.sh pack-machine.sh; do
  cp "$file" "$root/source/$file"
done
cp README.md "$root/README.md"
cp audit.txt "$root/AUDIT.txt"
{
  echo 'THUS Machine 0.1.0 — offline research distribution'
  echo "Source commit: $(git rev-parse HEAD)"
  echo 'Solanalib commit: 06f9e500a973055139810516bd23f39697799794'
  lean --version
  lake --version
  uname -sm
  sha256sum lake-manifest.json
  echo 'Build record is unsigned. No proof of deployed bytecode, runtime equivalence or consensus.'
} > "$root/BUILD-INFO.txt"
(cd "$root" && find . -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt)
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - -C "$work" "$name" | gzip -n > "dist/$name.tar.gz"
(cd dist && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
mkdir "$work/verify"
tar -xzf "dist/$name.tar.gz" -C "$work/verify"
(
  cd "$work/verify/$name"
  sha256sum --check SHA256SUMS.txt
  bin/thus-machine version
  bin/thus-machine transfer 100 20 7 1 1 1
  bin/thus-machine fee-check 1001 300 970 25 5 1 1
)
echo "Machine package created and extracted smoke tests passed: dist/$name.tar.gz"
