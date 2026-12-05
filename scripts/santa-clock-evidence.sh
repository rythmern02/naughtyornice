#!/usr/bin/env bash
# Evidence that a SantaEpoch clock closes its epochs with no keeper. Reads the clock's EpochOpened
# events from Mirror Node (each carries the HIP-1215 schedule it created) and, for every schedule,
# how it executed. Prints JSON.
#   scripts/santa-clock-evidence.sh <clock-evm-address> > evidence/phase3-clock-....json
set -euo pipefail
C=$1
M=${HEDERA_MIRROR_URL:-https://testnet.mirrornode.hedera.com}/api/v1
R=${HEDERA_TESTNET_RPC_URL:-https://testnet.hashio.io/api}
OPENED=$(cast keccak "EpochOpened(uint256,uint256,address)")
cid=$(curl -s "$M/contracts/$C" | jq -r .contract_id)
curl -s "$M/contracts/$cid/results/logs?order=asc&limit=100" | jq -c --arg t "$OPENED" '.logs[] | select(.topics[0] == $t)' |
  while read -r log; do
    epoch=$(cast to-dec "$(jq -r '.topics[1]' <<<"$log")")
    data=$(jq -r .data <<<"$log")
    closeAt=$(cast to-dec "0x${data:2:64}")
    shed=$(cast to-dec "0x${data:$((2 + 64 + 24)):40}")
    sid="0.0.$shed"
    sch=$(curl -s "$M/schedules/$sid")
    t=$(jq -r '.executed_timestamp // empty' <<<"$sch")
    tx=null
    [ -n "$t" ] && tx=$(curl -s "$M/transactions?timestamp=$t" |
      jq -c '.transactions[0] | {transaction_id, name, result, scheduled, charged_tx_fee}')
    jq -nc --argjson epoch "$epoch" --argjson closeAt "$closeAt" --arg openedAt "$(jq -r .timestamp <<<"$log")" \
      --argjson sch "$sch" --argjson tx "$tx" \
      '{epoch: $epoch, openedAt: $openedAt, closeAt: $closeAt, schedule: $sch.schedule_id,
        scheduleCreator: $sch.creator_account_id, payer: $sch.payer_account_id,
        executed: $sch.executed_timestamp, closeTx: $tx}'
  done | jq -s --arg clock "$C" --arg cid "$cid" \
    --argjson cur "$(cast call "$C" 'currentEpoch()(uint256)' --rpc-url "$R")" \
    --arg bal "$(cast balance "$C" --rpc-url "$R" --ether)" \
    '{clock: $clock, contractId: $cid, currentEpoch: $cur, balanceHbar: $bal,
      keeperlessCloses: [.[] | select(.closeTx.scheduled == true and .closeTx.result == "SUCCESS")] | length,
      epochs: .}'
