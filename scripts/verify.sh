#!/usr/bin/env bash
# Check NaughtyOrNice from a fresh clone: no keys, no spending, public endpoints only.
#   1. install, lint, build, typecheck, unit tests (TypeScript and Solidity)
#   2. Solidity fork tests against live Sepolia (ENSv2 subtree, Uniswap hook and checkout)
#   3. reconcile every line on the non.ledger HCS topic against its payment (Hedera and Sepolia)
#   4. recompute every published Santa verdict and compare with HCS and SantaEpoch
#   5. resolve every elf by ENS on Sepolia and compare with SantaRegistrar and its genome file
# Usage: scripts/verify.sh [--skip-tests]   (any value in the environment overrides verify.env)
set -euo pipefail
cd "$(dirname "$0")/.."

# public config; the caller's environment wins (e.g. a private SEPOLIA_RPC_URL)
while IFS='=' read -r k v; do
  [[ -z "$k" || "$k" == \#* ]] && continue
  if [[ -z "${!k:-}" ]]; then export "$k=$v"; fi
done < scripts/verify.env
# make sure nothing in this run can sign
unset SANTA_OPERATOR_PRIVATE_KEY SEPOLIA_DEPLOYER_PRIVATE_KEY SEPOLIA_BUYER_PRIVATE_KEY || true

fail=0
step() { printf '\n== %s\n' "$*"; }
retry() { "$@" || { echo "-- retrying once (public RPC)"; "$@"; }; }
in_contracts() { (cd contracts && "$@"); }
check() { if "$@"; then echo "-- pass"; else echo "-- FAIL: $*"; fail=1; fi; }
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

if [[ "${1:-}" != "--skip-tests" ]]; then
  step "install and build"
  pnpm install --frozen-lockfile
  check pnpm -s lint
  check pnpm -s build
  check pnpm -s typecheck

  step "TypeScript tests"
  check pnpm -s test

  step "Solidity unit tests"
  git submodule update --init --recursive contracts/lib
  check in_contracts env FOUNDRY_PROFILE=sepolia forge test --no-match-path 'test/fork/*'
  check in_contracts env FOUNDRY_PROFILE=hedera forge test --no-match-path 'test/fork/*'

  step "Solidity fork tests on live Sepolia ($SEPOLIA_RPC_URL)"
  # public RPCs are load-balanced: fork a block a few minutes old, which every backend has
  fork_tests() {
    local block
    block=$(( $(cast block-number --rpc-url "$SEPOLIA_RPC_URL") - 30 ))
    in_contracts env FOUNDRY_PROFILE=sepolia forge test --match-path 'test/fork/*' \
      --fork-url "$SEPOLIA_RPC_URL" --fork-block-number "$block"
  }
  check retry fork_tests
else
  pnpm -s build >/dev/null
fi

step "ledger: every REVENUE/COST line against its payment"
check env EVIDENCE_DIR="$scratch" pnpm -s -F @non/indexer reconcile

step "Santa: recompute each published verdict"
for f in evidence/verdicts/epoch-*.json; do
  n=$(basename "$f" .json); n=${n#epoch-}
  [[ "$n" =~ ^[0-9]+$ ]] || continue   # bridge records and drills are not published verdicts
  check env EVIDENCE_DIR="$scratch" pnpm -s -F @non/judge run-epoch "$n" --verify
done

step "ENS: elves resolve on Sepolia"
check pnpm -s -F @non/indexer ens-check

echo
if [[ $fail -eq 0 ]]; then echo "verify: ALL PASS"; else echo "verify: FAILURES above"; fi
exit $fail
