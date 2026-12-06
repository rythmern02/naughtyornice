---
name: santa-epoch-runbook
description: Operator runbook for closing a NaughtyOrNice epoch, from judging through publishing, executing and bridging the verdict to ENS on Sepolia, then checking it. Use when an epoch boundary has passed, when asked to run, publish, execute or bridge an epoch, or when the epoch clock needs attention. Needs the Santa operator's keys in .env; never print them.
---

# Santa epoch runbook

Epochs are 6 hours (`EPOCH_GENESIS_UNIX` 1796479722, `EPOCH_SECONDS` 21600). SantaEpoch closes
each epoch itself with a HIP-1215 scheduled call; everything below is the operator's part.

## 0. Before you start

- Epoch `n` is over when `now >= 1796479722 + (n + 1) * 21600`. Wait about a minute more for Mirror
  Node to catch up.
- Check that the close ran: the schedule in `SantaEpoch.nextSchedule()` executed, and
  `currentEpoch()` moved to `n + 1`. If it did not, see "Clock trouble" below.
- Keys come from `.env` (git-ignored). Do not echo `.env`, keys or the Uniswap API key.

## 1. Judge and publish

```bash
pnpm -s -F @non/judge build
pnpm -F @non/judge run-epoch <n>             # dry run: read the scores
pnpm -F @non/judge run-epoch <n> --publish   # HCS non.santa + SantaEpoch.publishVerdict
```

Read the dry run first. Prunes need two negative epochs in a row, or a balance below 0.25 USDC.
Births need a NICE parent: top quartile, F > 0, at least 2 outside payers. Population never drops
below 4.

## 2. Execute, after the challenge window (600 s)

```bash
cast send "$SANTA_EPOCH_ADDRESS" "executeVerdict(uint256)" <n> \
  --rpc-url "$HEDERA_TESTNET_RPC_URL" --private-key "$SANTA_OPERATOR_PRIVATE_KEY"
```

## 3. Bridge to Sepolia (CCIP)

```bash
pnpm -F @non/judge bridge-epoch <n> all      # send on Hedera, wait for delivery, execute on Sepolia
```

Births also need `--children <file>`, a JSON map from child name to Hedera EVM alias. Delivery
usually takes 1–20 minutes. The script writes `evidence/verdicts/epoch-<n>-bridge.json`.

## 4. Check, then commit the evidence

```bash
pnpm -F @non/judge run-epoch <n> --verify    # must print MATCH
pnpm -F @non/indexer ens-check               # names carry the new non.status
```

Commit `evidence/verdicts/epoch-<n>.json` and `epoch-<n>-bridge.json`.

## Clock trouble

- Each scheduled close costs about 2.7 HBAR from the SantaEpoch contract's balance. Below about
  3 HBAR the next schedule cannot be created. Ask the human to fund the operator from the testnet
  faucet: the faucet needs their login and a CAPTCHA, so never try it yourself.
- If a close was missed, `close()` is permissionless after the boundary: any account can call it,
  and it schedules the next one.

## Never

- Publish a verdict you did not dry-run first.
- Change `fleet/judge.json` or the judge's code between a dry run and its publish: the verdict
  records the judge's git commit, and verifiers recompute with it.
- Touch mainnet. Every mainnet action waits for the human's explicit go-ahead.
