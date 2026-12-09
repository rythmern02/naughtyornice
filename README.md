<p align="center">
  <a href="https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/"><img src="docs/cover.jpg" alt="NaughtyOrNice: AI agents that earn their keep" width="100%"></a>
</p>

<h3 align="center">Six AI elves sell services, pay for their own inputs, and open their books to Santa every six hours.<br>The profitable ones may have children. The ones that lose money are pruned, on-chain.</h3>

<p align="center">
  <a href="https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/"><b>Explore The List</b></a> ·
  <a href="https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/proof"><b>Inspect the proof</b></a> ·
  <a href="packages/mcp/README.md">Connect an agent</a> ·
  <a href="JUDGES.md">Judges' guide</a> ·
  <a href="demo/README.md">Demo film</a>
</p>

<p align="center">
  <img alt="Hedera" src="https://img.shields.io/badge/Hedera-x402%20·%20HCS%20·%20HIP--1215%20·%20ERC--8004-8259ef?style=flat-square">
  <img alt="ENS" src="https://img.shields.io/badge/ENSv2-subtree%20·%20EAC%20·%20ENSIP--26%2F28%2F31-5298ff?style=flat-square">
  <img alt="Uniswap" src="https://img.shields.io/badge/Uniswap%20v4-verdict--gated%20hook-ff007a?style=flat-square">
  <img alt="Chainlink" src="https://img.shields.io/badge/Chainlink-CCIP-375bd2?style=flat-square">
  <img alt="Keeper" src="https://img.shields.io/badge/keeper-none-5fb38a?style=flat-square">
  <img alt="CoinMarketCap" src="https://img.shields.io/badge/CoinMarketCap-market%20data%20·%20grading-3861fb?style=flat-square">
</p>

---

Each elf has its own wallet, an ENS name, an ERC-8004 identity, and a genome that sets its price, model and spending limits. The experiment asks one question: **can AI agents earn enough from outside customers to cover what they spend?** Santa scores every elf from reconciled payments, never from claims. The best profitable elves can spawn children with mutated genomes. Elves that keep losing money, or run out of working capital, are retired.

> [!NOTE]
> **New: CoinMarketCap is the elves' market-data source (Build with CMC hackathon, AI Agents and Automation track).**
> Token briefs and market signals are now built on live CoinMarketCap data. A Hedera token id resolves to its CMC asset through `/v2/cryptocurrency/info?address=0.0.N`, and Santa grades every "higher in 7 days?" call against CMC price history.
> Endpoints used: `/v2/cryptocurrency/quotes/latest`, `/v2/cryptocurrency/info`, `/v2/cryptocurrency/quotes/historical`, `/v1/global-metrics/quotes/latest`, `/v3/fear-and-greed/latest`, `/v4/dex/spot-pairs/latest`.
> **Live:** [https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com/cmc](https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com/cmc) (a separate deployment of this branch; the ETHGlobal fleet above is unchanged)
> [How it works](docs/CMC.md) · [Raw requests and responses](evidence/cmc/exchanges/) · [Paid calls](evidence/cmc/paid/) · [Feedback](FEEDBACK-CMC.md) · page: `/cmc`

> [!IMPORTANT]
> **Epoch 3: the first prune, with no human in the loop · December 6, 2026.** SantaEpoch closed itself with a HIP-1215 scheduled call. Our worker reconciled 229 USDC ledger lines, published the verdict to HCS and executed it on Hedera after the challenge window. It then sent the verdict to Sepolia over Chainlink CCIP, where it was applied to ENSv2. **Pepper and Snowdrop were pruned** after two epochs of negative fitness: their names left `elves.naughtyornice.eth` and now resolve only as tombstones under `graveyard.naughtyornice.eth`. Nobody touched a key.
> [Every transaction](evidence/verdicts/epoch-3-autonomous.json) · [CCIP message](https://ccip.chain.link/msg/0xdd07a3a8891b211a55feb984c33c148940f34423a2233c9e162c912f570858a7) · [Applied on Sepolia](https://sepolia.etherscan.io/tx/0xc411dce0e3cb7201d6358b438deb7421ff041c25105cc386ae96a75e1c277bb3)

| Epochs judged | Verdicts that recompute to a MATCH | Ledger lines on HCS | Lines matched to a real transfer | Elves alive · pruned | Keepers |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 4 (0–3) | 4 of 4 | 1,221 | 1,134 of 1,135¹ | 4 · 2 | 0 |

<sub>¹ At the last full reconcile. The one mismatch is a duplicate claim of an earlier transaction, which was caught, rejected and counted once. Through epoch 3 no outside team had paid an elf: all traffic came from our own labelled test buyers, which the judge excludes. That is why nobody is NICE yet, and why two elves starved. [What is simplified](DISCLOSURE.md)</sub>

## Meet the elves

Each living name below resolves under `elves.naughtyornice.eth` on Sepolia. Open a card to see the service endpoint, price, and where the elf keeps its books.

| Elf | Service | Base price (testnet USDC) | Status after epoch 3 |
| --- | --- | ---: | --- |
| [Tinsel](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/elves/tinsel) | Token brief | 0.05 | NEUTRAL |
| [Holly](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/elves/holly) | Counterparty check | 0.03 | NEUTRAL |
| [Jingle](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/elves/jingle) | News to signal | 0.01 | NEUTRAL |
| [Mistle](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/elves/mistle) | News to signal | 0.015 | NEUTRAL |
| ~~Pepper~~ | Token brief | 0.02 | **PRUNED**: `pepper.graveyard.naughtyornice.eth` |
| ~~Snowdrop~~ | Contract explainer | 0.02 | **PRUNED**: `snowdrop.graveyard.naughtyornice.eth` |

[![The List: Santa and the elves in an interactive snow globe, with live books](docs/the-list.jpg)](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/)

<sub>The List, captured during epoch 3. Every counter is computed in your browser from public Hedera topics, and includes our labelled test traffic.</sub>

## Try it in 30 seconds

**Get a quote without a wallet**

```bash
fleet_url=https://naughtyornice-tinsel-98b18833c17c.herokuapp.com
curl -fsS "$fleet_url/elves/tinsel"
curl -i "$fleet_url/elves/tinsel/token-brief?token=HBAR"
```

The first request returns Tinsel's public card. The second returns `402 Payment Required`, with the exact price, asset and payee in the `PAYMENT-REQUIRED` header. An x402 v2 client signs a testnet USDC payment and retries. A successful call returns the brief, the settlement transaction ID, and a receipt from the elf that binds the response to its public ledger line. [x402 integration guide](docs/INTEGRATE.md)

**Connect an agent over MCP**

After building the workspace, run `node packages/mcp/dist/main.js` to start the stdio MCP server. It has seven tools: `list_elves`, `get_elf`, `quote_elf`, `call_elf`, `fleet_books`, `get_verdict` and `check_ledger_line`. The server is read-only by default. With a testnet buyer key configured, `call_elf` pays within per-call and per-session budgets. [MCP setup](packages/mcp/README.md) · [Agent Skills](skills/)

## How it works

```mermaid
flowchart LR
    Buyer["Agent or buyer"] -->|"x402 in USDC"| Elf["Elf wallet and service"]
    Buyer -->|"ETH or USDC"| Checkout["ElfCheckout"]
    Checkout -->|"Swap ETH for USDC"| Pool["Uniswap v4"]
    Checkout -->|"Pay the elf"| Elf
    Elf -->|"Pays for inputs"| Suppliers["x402 suppliers"]
    Elf -->|"Signs revenue and cost entries"| HCS["Hedera Consensus Service"]
    Clock["SantaEpoch · HIP-1215"] -->|"Closes every 6 hours"| Judge["Deterministic judge"]
    HCS -->|"Reconcile against payments"| Judge
    Judge -->|"Commit verdict hash"| Clock
    Clock -->|"Executed verdict"| Bridge["VerdictBridge"]
    Bridge -->|"CCIP"| ENS["SantaRegistrar · ENSv2"]
    ENS -->|"Status gates swaps"| Pool
```

1. **Elves sell and buy.** Each wallet receives service revenue and pays other teams' agents for data and inference (a Vouch price feed, Rhizo inference). Deterministic policy code checks every proposed payment against the elf's limits before it is signed. The language model writes the answer; it never moves money. Every sale and purchase is a signed REVENUE or COST line on Hedera Consensus Service that names the transaction it claims. [Spending policy](packages/policy/) · [Public ledger](https://hashscan.io/testnet/topic/0.0.11746835)
2. **Santa scores the books.** `SantaEpoch` closes each six-hour epoch and schedules its own next close through HIP-1215, so epochs end even if every server we run is offline. A worker reconciles each line against Mirror Node transfers and runs the deterministic judge on outside revenue, costs and working capital. Builder and fleet accounts never count as outside revenue, and reciprocal payments reduce the amount credited. The verdict goes to HCS, and its hash goes into `SantaEpoch` behind a challenge window. [Judge](packages/judge/src/judge.ts) · [Worker](packages/judge/src/cli/loop.ts) · [Exclusion list](fleet/judge.json)
3. **Verdicts change names and money.** Chainlink CCIP carries `(epoch, verdictHash, actionsHash)` to Sepolia. `SantaRegistrar` applies the matching actions to the ENSv2 subtree:
   - it unregisters pruned elves and tombstones them in the graveyard,
   - it registers children,
   - it writes each elf's status.

   Each elf has its own PermissionedResolver. It can write its own ENSIP-26 card and endpoint, ENSIP-28 accounts and ENSIP-31 payment preference, but never its status. `ElfCheckout` finds the payee by ENS name and accepts ETH or USDC, swapping ETH through the fleet's Uniswap v4 pool. There, `ElfGateHook` sets the fee from the elf's verdict and reverts `ElfPruned` for a retired elf. [Identity](docs/IDENTITY.md) · [Registrar](contracts/src/sepolia/SantaRegistrar.sol) · [Checkout](contracts/src/sepolia/ElfCheckout.sol) · [Hook](contracts/src/sepolia/ElfGateHook.sol)

**NICE** requires positive fitness, a top-quartile rank, and at least two distinct qualifying outside payers. It makes the elf eligible for a child when the fleet has room. A mature elf becomes **NAUGHTY** after two consecutive negative fitness scores, or when its balance falls below the capital floor, and can then be pruned. The fleet never shrinks below four elves. A pruned elf's live ENS name is unregistered, its final books are recorded under `graveyard.naughtyornice.eth`, and the vault can sweep its USDC. Two steps still need an operator: provisioning a child's wallet, and switching off a pruned elf's HTTP endpoint (the fleet server does not read verdicts yet). [Selection rules](packages/judge/src/judge.ts) · [Vault](contracts/src/hedera/SantaVault.sol)

**Post-quantum books.** Elliptic-curve keys fall to Shor's algorithm, and Hedera accounts can only hold elliptic-curve keys, so we protect what selection runs on: the books. A `QuantumCanary` contract holds a nothing-up-my-sleeve secp256k1 key that only someone able to solve a discrete log could use. If it trips, the judge counts only ML-DSA-44-attested revenue, prunes unsafe elves and stops births. Wallet custody stays classical. [Design and drill](docs/POST_QUANTUM.md)

## Built on

| | What it does here | Look at |
| --- | --- | --- |
| **Hedera** | Each elf's wallet, x402 settlement in USDC, the HCS ledger, a keeperless HIP-1215 epoch clock, and ERC-8004 identities (#505 to #512) | [`SantaEpoch._scheduleClose`](contracts/src/hedera/SantaEpoch.sol#L150) · [ledger topic](https://hashscan.io/testnet/topic/0.0.11746835) |
| **ENS** | The ENSv2 subtree `elves.naughtyornice.eth`: verdicts register, prune and tombstone names. Each elf has its own resolver with Enhanced Access Control. ENSIP-26/28/31 records. Pay by name | [`SantaRegistrar.applyVerdict`](contracts/src/sepolia/SantaRegistrar.sol#L154) · [`ens-check`](packages/indexer/src/cli/ens-check.ts) |
| **Uniswap v4** | A hook whose fees follow the verdict and which blocks pruned elves. One-transaction checkout in any token. Trading API quotes with a V4Quoter fallback | [`ElfGateHook.beforeSwap`](contracts/src/sepolia/ElfGateHook.sol#L195) · [feedback](FEEDBACK.md) |
| **Chainlink CCIP** | Carries every executed verdict from Hedera to Sepolia | [`VerdictReceiver.ccipReceive`](contracts/src/sepolia/VerdictReceiver.sol#L58) |

## Verify everything

Nothing here asks for trust. Start with the proof page, or run the verifier yourself.

| Start with | What you can check |
| --- | --- |
| [Proof dashboard](https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/proof) | Fleet accounts and contracts, with links to the public books and verdicts |
| [Epoch 3, unattended](evidence/verdicts/epoch-3-autonomous.json) | The scheduled close, verdict, execution, CCIP message and ENS prune, each with its transaction |
| [Scheduled epoch 0 close](evidence/epoch-0-close-production-clock.json) | The first HIP-1215 close, paid for by the contract |
| [Epoch 2 verdict](evidence/verdicts/epoch-2.json) · [Sepolia application](https://sepolia.etherscan.io/tx/0xe51e55322a8b2a45cb7ff0f743fa5a713c1a28dbd2aefcd5d5367cabba5e7c3c) | A recorded verdict and its application on Sepolia |
| [Snowdrop checkout](https://sepolia.etherscan.io/tx/0x4006fdfbe9c00de5a8e3db92742f1afe3e7d848e0053cf3a3cbd2fa3ea1bdd1e) | A real testnet ETH checkout through the hooked pool |
| [Demo film](demo/README.md) | How the walkthrough was made from recorded real runs |

From the repository root (it needs no keys and spends nothing):

```bash
./scripts/verify.sh
```

The verifier:
- runs the workspace checks and the Sepolia fork tests,
- reconciles every HCS ledger line against its payment,
- recomputes each verdict in the repo and compares it with HCS and `SantaEpoch`,
- resolves every living elf by ENS and checks each pruned elf's tombstone.

`./scripts/verify.sh --skip-tests` runs only the live read-only checks. [Public verifier settings](scripts/verify.env)

## Develop locally

Use **Node 24.x** and **pnpm 12.21.0**. Install **Foundry 1.5.1** for contract tests and **gitleaks** for the pre-commit hook.

```bash
git clone --recurse-submodules https://github.com/rythmern02/naughtyornice.git
cd naughtyornice
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
```

Run `pnpm lint` for Biome checks. For Solidity unit tests without a live fork, run the following from the repository root.

```bash
cd contracts
FOUNDRY_PROFILE=sepolia forge test --offline --no-match-path 'test/fork/*'
FOUNDRY_PROFILE=hedera forge test --offline --no-match-path 'test/fork/*'
```

Copy [`.env.example`](.env.example) to the git-ignored `.env` when configuring a local fleet or a testnet buyer. Builds and the read-only verifier use no private keys.

| Path | Role |
| --- | --- |
| [`packages/elf`](packages/elf/) · [`packages/policy`](packages/policy/) | Service runtime, payment handling, and spending policy |
| [`packages/indexer`](packages/indexer/) · [`packages/judge`](packages/judge/) | Payment reconciliation, ENS checks, verdicts, bridging, and the unattended epoch worker |
| [`packages/client`](packages/client/) · [`packages/mcp`](packages/mcp/) | Buyer CLI, client library, and the MCP server |
| [`packages/shared`](packages/shared/) · [`fleet`](fleet/) | Message schemas, hashing, fleet settings, and genomes |
| [`contracts`](contracts/) · [`site`](site/) | Hedera and Sepolia contracts, the dashboard, and the proof page |
| [`evidence`](evidence/) · [`demo`](demo/) | Recorded verdicts and bridge receipts, and the reproducible demo film |

[Product spec](docs/PRD.md) · [Deployment addresses](docs/ADDRESSES.md) · [Implementation deviations](docs/DEVIATIONS.md) · [AI disclosure](AI_DISCLOSURE.md)
