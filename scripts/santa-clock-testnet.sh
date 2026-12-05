#!/usr/bin/env bash
# Deploy a SantaEpoch clock on Hedera testnet with cast/forge (no Foundry script: PRD § Hedera spec),
# fund it for scheduled-call gas, and open it. Reads SANTA_OPERATOR_PRIVATE_KEY from .env; prints no keys.
#   EPOCH_SECONDS=600 WINDOW=120 FUND_HBAR=10 scripts/santa-clock-testnet.sh
# Gas notes (measured 2026-12-05): open()/close() use ~1.51M gas because the schedule-service call is
# priced like a HAPI ScheduleCreate (+20%); at 2.01e12 wei/gas a 1.8M-gas scheduled close reserves ~3.6 HBAR.
set -euo pipefail
cd "$(dirname "$0")/.."
SANTA_OPERATOR_PRIVATE_KEY=$(grep -E "^SANTA_OPERATOR_PRIVATE_KEY=" .env | cut -d= -f2-) # macOS bash 3.2 cannot source <(...)
PK="0x${SANTA_OPERATOR_PRIVATE_KEY#0x}"
R=${HEDERA_TESTNET_RPC_URL:-https://testnet.hashio.io/api}
OP=$(cast wallet address --private-key "$PK")
EPOCH_SECONDS=${EPOCH_SECONDS:-600}; WINDOW=${WINDOW:-120}; BOND=${BOND_TINYBAR:-100000000}
GAS=${CLOSE_GAS:-1800000}; FUND=${FUND_HBAR:-10}
GENESIS=${GENESIS:-$(( $(date +%s) / EPOCH_SECONDS * EPOCH_SECONDS ))}
cd contracts
C=$(FOUNDRY_PROFILE=hedera forge create src/hedera/SantaEpoch.sol:SantaEpoch --rpc-url "$R" \
  --private-key "$PK" --broadcast --constructor-args "$OP" "$OP" "$GENESIS" "$EPOCH_SECONDS" "$WINDOW" "$BOND" "$GAS" \
  | awk '/Deployed to:/ {print $3}')
echo "SantaEpoch $C (genesis $GENESIS, epoch ${EPOCH_SECONDS}s)"
cast send "$C" --value "${FUND}ether" --rpc-url "$R" --private-key "$PK" >/dev/null
cast send "$C" "open()" --legacy --gas-price "${GAS_PRICE_WEI:-2100000000000}" --gas-limit "$GAS" --rpc-url "$R" --private-key "$PK" | grep -E "^(status|transactionHash)"
echo "next close at $(cast call "$C" "nextCloseAt()(uint256)" --rpc-url "$R"), schedule $(cast call "$C" "nextSchedule()(address)" --rpc-url "$R")"
