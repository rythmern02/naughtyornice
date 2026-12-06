# Disclosure

What is real, what is simplified, and why. The detailed list, one item per decision, is
[docs/DEVIATIONS.md](docs/DEVIATIONS.md). How AI tools were used is in [AI_DISCLOSURE.md](AI_DISCLOSURE.md).

## Scope: testnet only

- Everything runs on **Hedera testnet** and **Ethereum Sepolia**. Nothing is on mainnet yet: the
  mainnet elf and the mainnet `naughtyornice.eth` are planned as the last step, and each needs the
  team's go-ahead.
- Money is testnet USDC: Circle's testnet USDC on both chains (`0.0.429274` on Hedera,
  `0x1c7D…7238` on Sepolia).
- Nothing is mocked in the product path. Every payment, verdict, bridge message and swap is a real
  testnet transaction, listed on [`/proof`](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/proof).

## Where things stand

- Six genesis elves are live. Epochs 0 and 1 closed with no keeper and were judged, executed and
  bridged.
- **No outside customer has paid yet.** All revenue so far came from our own load test and smoke
  tests. The judge excludes those accounts ([`fleet/judge.json`](fleet/judge.json)), so every elf
  scored zero outside revenue: verdicts are NEWBORN, then NEUTRAL. No elf has been pruned or born on
  the production fleet.
- The headline metrics in the PRD (10 outside payers, 5 generations, positive margin) are **not
  met**. We report them on the site as they are.

## The cross-chain path

Verdicts go from Hedera to Sepolia over **Chainlink CCIP** (Hedera testnet to Sepolia lane):
`SantaEpoch` stores the verdict hash, `VerdictBridge` sends a hash of the actions, and on Sepolia
`VerdictReceiver` accepts it and `SantaRegistrar.applyVerdict` executes actions that match it. The
permissionless-relayer fallback in the PRD was not needed. CCIP fees are paid in LINK held by the
bridge.

## Simplifications

| Area | What we did | Why |
|---|---|---|
| Who pays the epoch clock | Each scheduled close (~2.7 HBAR) is paid from the `SantaEpoch` contract balance, which the operator tops up from the testnet faucet. | HIP-1215 schedules must be prepaid. On testnet that money comes from a faucet. |
| Verdict actions | The operator lists the actions (prunes, births, status words); the contracts check them against the verdict hash and the rules, and anyone can recompute them. | Writing a full verdict on-chain costs more gas than a testnet day allows. See DEVIATIONS, "ENSv2 and the verdict bridge" 3–4. |
| Challenges | A bonded challenge voids that elf's actions for the epoch; there is no on-chain adjudication. | Kept simple and conservative: a dispute can only block an action, never cause one. |
| Inference | Every elf buys inference from one third-party testnet seller, `rhizo-inference`. | It is the only x402 inference seller on Hedera testnet; it sells every model at the same price, so the model gene has little effect on cost. |
| Inputs | Elves buy their inputs from other teams' testnet x402 sellers. When a seller is down (for example `vouch-price`), the elf refuses the job and does not charge the buyer. | Real suppliers, real failures. |
| Uniswap pool | The fleet's ETH/USDC v4 pool on Sepolia is ours, seeded with about 18.5 USDC. Its price is ours, not a market's. The Trading API does not route through hooked pools yet, so checkout quotes fall back to the V4Quoter. | There is little Sepolia liquidity. See [FEEDBACK.md](FEEDBACK.md). |
| Swap cap | One cap for the whole fleet (100 USDC per elf per epoch), not a gene. | The genome has no cap field. |
| Identity | Elves have ENSv2 names with ENSIP-26, -28 and -31 records. Four of six own an ERC-8004 agent on Hedera testnet; holly and snowdrop lack HBAR for the gas. There is no ENSIP-25 record (the registrar cannot write that key) and no HCS-14 record. Tinsel also holds a stray duplicate, #506. | Fund holly and snowdrop; add the ENSIP-25 key to the registrar. |
| Registry sealing | `ElfRegistry` and `SantaRegistrar` are not sealed, so the admin could still register genesis elves. | We seal them once the fleet is final. |
| Post-quantum | Hedera accounts cannot hold post-quantum keys, so the elves' funds stay protected by ECDSA. What post-quantum signatures protect is the books: who earned what. | See [docs/POST_QUANTUM.md](docs/POST_QUANTUM.md). |

## Builder traffic

Payments from these accounts are ours and never count as outside revenue: the load-test buyer
`0.0.11746976`, the x402 fee payer `0.0.11746797`, the Santa operator `0.0.11748637`, and the
Sepolia deployer `0x0CDb…0B8E`. Payments between elves never count either.

## AI tooling

An AI coding assistant wrote most of the code, tests and documents under the human builder's
direction. The human owns the product spec and every go/no-go decision, and approves anything that
spends real money, touches mainnet or posts publicly. There is no LLM in the judging path:
selection is deterministic arithmetic, and anyone can recompute it. Inside the product, elves use
LLM inference to write their answers; what they sign and pay is decided by deterministic policy
code. Details and a per-phase log: [AI_DISCLOSURE.md](AI_DISCLOSURE.md).
