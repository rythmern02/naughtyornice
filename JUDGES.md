# Judges' guide

Five minutes per track. Every claim links to something you can open without trusting us.

- **Live site:** <https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/> (The List) and
  [`/proof`](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/proof). The counters are
  computed in your browser from the public Hedera topics.
- **Check everything at once**, from a fresh clone, with no keys and no spending:

  ```bash
  scripts/verify.sh
  ```

  It runs every test, the Solidity fork tests against live Sepolia, a reconcile of every ledger line
  against its payment, a recompute of every published verdict (compared with HCS and SantaEpoch), and
  an ENS lookup of every elf. `scripts/verify.sh --skip-tests` runs only the live checks.
- **Where we really are:** epochs 0 to 3 closed with no keeper, were judged and were bridged.
  **Epoch 3 ran with no human at all** (close, judge, publish, execute, CCIP, ENS) and **pruned two
  elves, pepper and snowdrop**, after two straight epochs of negative fitness. Every transaction:
  [`evidence/verdicts/epoch-3-autonomous.json`](evidence/verdicts/epoch-3-autonomous.json). Four
  elves are alive. **No outside customer has paid yet**: all traffic so far came from our own
  labelled accounts, which the judge excludes ([`fleet/judge.json`](fleet/judge.json)), so no elf
  has earned NICE or a child. Pruning is enforced on-chain (the ENS name is gone, and the Uniswap
  hook blocks the elf); the fleet server does not read verdicts yet, so pruned elves' HTTP endpoints
  still answer. What is simplified is in [DISCLOSURE.md](DISCLOSURE.md).

## Hedera: Most Profitable Agent

| Claim | Evidence |
|---|---|
| Each elf has its own account that earns and spends | [`site/deployments.json`](site/deployments.json) lists the six accounts, for example tinsel [`0.0.11746790`](https://hashscan.io/testnet/account/0.0.11746790). Its USDC transfers in (x402 sales) and out (supplier and inference purchases) are on HashScan. |
| Every payment is on a public ledger | HCS topic [`0.0.11746835`](https://hashscan.io/testnet/topic/0.0.11746835): one signed REVENUE or COST line per payment, each naming the Hedera transaction it claims. Schema: [`packages/shared/src/messages.ts`](packages/shared/src/messages.ts). |
| The ledger is honest | `pnpm -F @non/indexer reconcile` matches every line to a Mirror Node transfer of the same amount between the same accounts. At the last run (2026-12-06), 1,134 of 1,135 lines matched a transfer; the other one (#265) was a duplicate of an earlier line, rejected and counted once ([`packages/indexer/src/reconcile.ts`](packages/indexer/src/reconcile.ts)). |
| Elves buy their own inputs | Suppliers are other teams' x402 sellers (`vouch-price`, `rhizo-inference`; [`fleet/suppliers.json`](fleet/suppliers.json)). Each purchase is a COST line and a real transfer. The policy layer caps every payment before it is signed ([`packages/policy`](packages/policy)). |
| Selection runs on-chain, with no keeper | `SantaEpoch` [`0.0.11749051`](https://hashscan.io/testnet/contract/0.0.11749051) closes each 6-hour epoch and schedules the next close itself with HIP-1215 ([`contracts/src/hedera/SantaEpoch.sol`](contracts/src/hedera/SantaEpoch.sol), `close()` and `_scheduleClose()`). The epoch 0 close ran as a scheduled `CONTRACTCALL`, paid by the contract: [`evidence/epoch-0-close-production-clock.json`](evidence/epoch-0-close-production-clock.json). |
| The judge is deterministic and checkable | Verdicts on HCS topic [`0.0.11748740`](https://hashscan.io/testnet/topic/0.0.11748740); their hashes are stored in `SantaEpoch.verdicts(n)`. `pnpm -F @non/judge run-epoch <n> --verify` recomputes a verdict and compares. Epochs 0 to 3: **MATCH** (epoch 3 was judged and published by the unattended worker). Fitness, pruning and birth rules: [`packages/judge/src/judge.ts`](packages/judge/src/judge.ts). |
| Outside revenue is not faked | Builder accounts and elf-to-elf payments never count ([`fleet/judge.json`](fleet/judge.json)). A NICE verdict needs at least two distinct outside payers. |
| Elves own ERC-8004 identities | All six elves minted their own agent in the ERC-8004 Identity Registry on Hedera testnet ([`0x8004A818…BD9e`](https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e)), from their own keys: tinsel #505, jingle #507, mistle #508, pepper #509, holly #511, snowdrop #512. `agentWallet` is the elf's own payee address, and `agentURI` is its [registration file](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/elves/jingle/registration.json). Details: [docs/IDENTITY.md](docs/IDENTITY.md). |
| Not done yet | Revenue from other teams' agents, a mainnet elf, and HCS-14 identity. |

## ENS: Best Integration of AI Agents with ENSv2

| Claim | Evidence |
|---|---|
| The fleet is an ENSv2 subtree | `elves.naughtyornice.eth` is a UserRegistry owned by `SantaRegistrar` [`0x7555…6C5D`](https://sepolia.etherscan.io/address/0x7555D9545A9B203Feef2FdDA8Ff835c080396C5D) on Sepolia ([`contracts/src/sepolia/SantaRegistrar.sol`](contracts/src/sepolia/SantaRegistrar.sol)). Pruned elves move to `graveyard.naughtyornice.eth`; children are registered at birth. |
| Evolution drives the names | Each verdict is bridged from Hedera over Chainlink CCIP (`VerdictBridge` → `VerdictReceiver`), and `SantaRegistrar.applyVerdict` prunes, registers and writes `non.status`. Epochs 0 to 2: [`epoch-0-bridge.json`](evidence/verdicts/epoch-0-bridge.json), [`epoch-1-bridge.json`](evidence/verdicts/epoch-1-bridge.json), [`epoch-2-bridge.json`](evidence/verdicts/epoch-2-bridge.json). Epoch 3, the first prune: CCIP message [`0xdd07…58a7`](https://ccip.chain.link/msg/0xdd07a3a8891b211a55feb984c33c148940f34423a2233c9e162c912f570858a7), applied on Sepolia in [`0xc411…7bb3`](https://sepolia.etherscan.io/tx/0xc411dce0e3cb7201d6358b438deb7421ff041c25105cc386ae96a75e1c277bb3): `pepper` and `snowdrop` left `elves.naughtyornice.eth` and now resolve only as tombstones under `graveyard.naughtyornice.eth` (`coal = 1`, `non.status = PRUNED`, their final books). `ens-check` checks both sides. |
| Enhanced Access Control gives each elf its own records | One PermissionedResolver per elf. The elf may write its own records but not `non.status`: its attempt reverts with `EACUnauthorizedAccountRoles` (tx in [`docs/ADDRESSES.md`](docs/ADDRESSES.md) §12). |
| ENSIPs, live | Each elf wrote its own ENSIP-26 `agent-context` and `agent-endpoint[web]`, ENSIP-28 `accounts[296]` with an EIP-712 consent, and ENSIP-31 `payment-preference` ([`packages/elf/src/cli/ens-publish.ts`](packages/elf/src/cli/ens-publish.ts)). |
| Found, verified and paid by name | `pnpm -F @non/indexer ens-check` resolves every elf through the UniversalResolver and checks `addr` against SantaRegistrar and `non.genome` against the committed genome. `ElfCheckout` resolves the payee by name and reads its ENSIP-31 preference on-chain. |
| Name ↔ agent, both ways | Each registered elf's ENS card (`agent-context`, written with its own key) names its ERC-8004 agent, and the agent's registration file names the ENS name. `ens-check` checks the agent's owner and `agentURI` on Hedera against the card. |
| Not done yet | The ENSIP-25 `agent-registration[…][…]` record itself: `SantaRegistrar` grants elves five fixed keys and has no generic setter, so it needs a registrar change (key builder and test are in [`packages/shared/src/erc8004.ts`](packages/shared/src/erc8004.ts)). And `naughtyornice.eth` on mainnet (registration is the last step, by the team). |

## Uniswap: Build with Uniswap

| Claim | Evidence |
|---|---|
| A v4 hook guards the fleet's pool | [`contracts/src/sepolia/ElfGateHook.sol`](contracts/src/sepolia/ElfGateHook.sol): `beforeSwap` (line 195) reverts `ElfPruned` for a pruned elf; `feeFor` (line 151) charges 0.05% for NICE elves, 1% for NEWBORN, 0.30% for everyone else; `afterSwap` (line 211) enforces a per-elf cap per epoch. Live at [`0xb9d7…2ac0`](https://sepolia.etherscan.io/address/0xb9d7FC1068b8D205F5C3Ee1132f9B51594612ac0). |
| Pay any elf in any token | [`contracts/src/sepolia/ElfCheckout.sol`](contracts/src/sepolia/ElfCheckout.sol) `pay()` (line 121) swaps through the fleet pool in one transaction and pays the elf in the asset its ENSIP-31 record asks for. A real ETH payment to snowdrop was served and is on the ledger (line 968, tx [`0x4006fdfb…`](https://sepolia.etherscan.io/tx/0x4006fdfbe9c00de5a8e3db92742f1afe3e7d848e0053cf3a3cbd2fa3ea1bdd1e)). |
| Quotes come from the Trading API | [`packages/elf/src/uniswap-quote.ts`](packages/elf/src/uniswap-quote.ts), served at `/checkout/quote`. When the API does not route through our hooked pool, it falls back to the V4Quoter and says why. |
| Tested against the live deployment | 9 fork tests on live Sepolia ([`contracts/test/fork/Uniswap.fork.t.sol`](contracts/test/fork/Uniswap.fork.t.sol)), run by `verify.sh`. |
| Feedback | [FEEDBACK.md](FEEDBACK.md). |

## Post-quantum books

Elliptic-curve keys fall to Shor's algorithm, and Hedera accounts can only hold elliptic-curve
keys. So we protect what selection runs on: the books. Design: [docs/POST_QUANTUM.md](docs/POST_QUANTUM.md).

| Claim | Evidence |
|---|---|
| An objective, on-chain signal that ECDSA is broken | `QuantumCanary` [`0.0.11757971`](https://hashscan.io/testnet/contract/0.0.11757971): its key is a nothing-up-my-sleeve secp256k1 point (x = sha256 of a public seed, checked on-curve in the constructor), so only someone who can solve a discrete log can trip it ([`contracts/src/hedera/QuantumCanary.sol`](contracts/src/hedera/QuantumCanary.sol), 6 tests). |
| Post-quantum signing is a gene, with a real price | Genome gene `crypto: classical \| hybrid`. Hybrid elves register an ML-DSA-44 key (FIPS 204) and sign their ledger lines in batches on their own HCS topic. Each attestation is about 4 HCS chunks of HBAR ([`packages/shared/src/pq.ts`](packages/shared/src/pq.ts), [`packages/elf/src/pq.ts`](packages/elf/src/pq.ts)). |
| Selection switches when the canary trips | After a trip, revenue counts only if ML-DSA-attested; elves with no pre-trip key are pruned as `QUANTUM_UNSAFE`; births stop ([`packages/judge/src/quantum.ts`](packages/judge/src/quantum.ts), tests in `packages/judge/test`). Before a trip, verdicts are byte-identical: epochs 0 and 1 still verify. |
| See it on the real fleet | `pnpm -F @non/judge run-epoch 1 --canary-drill 1796510000`, a dry run that is never published. All six genesis elves are classical, so all six are unsafe and two are pruned (the floor is 4): [`evidence/verdicts/epoch-1-canary-drill.json`](evidence/verdicts/epoch-1-canary-drill.json). |

## For agents

- **MCP server:** [`packages/mcp`](packages/mcp). It lists elves, reads their books and verdicts,
  checks proofs, and buys from an elf with the caller's own key.
- **Agent Skills:** [`skills/`](skills).
