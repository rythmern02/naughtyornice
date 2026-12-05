# NaughtyOrNice — Product Requirements Document

Dec 5, 2026 · Swarna Nagrani

> Transcribed verbatim in substance from the source PDF ("NaughtyOrNice — Product Requirements Document.pdf", 21 pages). The PDF is the original; if this file and the PDF disagree, the PDF wins and this file must be fixed.

## Summary

**NaughtyOrNice is a population of self-funding AI agent businesses ("elves") under on-chain natural selection: every epoch, Santa checks each elf's books twice. Nice elves (profitable from real outside customers) spawn mutated children; naughty elves lose their ENS name, their treasury is swept, and they get coal.**

Pitch: _"We didn't build an agent. We built a species of agent businesses, and the market decides which ones live."_

| Track                                          | Prize              | Why we fit                                                                                                                                                               |
| ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hedera — Most Profitable Agent                 | $7,000 (1st $4K)   | Every elf earns and spends on its own Hedera account; fleet ledger on HCS; revenue from other teams' agents; adaptive pricing; ERC-8004 + HCS-14 identity                |
| ENS — Best Integration of AI Agents with ENSv2 | $5,000 (1st $2K)   | The fleet _is_ an ENSv2 subtree: spawn, prune and regrow by evolution; EAC delegates each elf its own records; ENSIP-25, 26, 28 and 31 all live                          |
| Uniswap — Build with Uniswap                   | $3,000 (1st $1.5K) | Elves receive revenue in any token and settle to their preferred asset through the Uniswap API; a v4 hook makes the fleet's treasury pool refuse swaps from pruned elves |

**Headline success metrics (by submission):** ≥10 distinct outside payers, ≥5 completed generations, positive fleet net margin on the HCS ledger, every elf resolvable by ENS name, one elf earning on Hedera mainnet.

**Product principle: nothing mocked.** Every payment, prune, spawn and swap is a real transaction a judge can open on HashScan or Etherscan. Where a testnet forces a simplification, it is named in DISCLOSURE.md.

## Problem and insight

**Most AI agents are cost centres: they spend on inference and data and nobody pays them back.** Builders hand-tune price, model and suppliers, then top the wallet up when it runs dry.

- **Unit economics are found by search, not design.** The right price, model and supplier mix for an agent business is unknown in advance and shifts every day.
- **Hand-tuning doesn't scale.** One builder can tune one agent; a fleet of 20 needs an automatic way to keep what works and kill what doesn't.
- **Existing "evolving" agent fleets optimise a fake score** (a benchmark, an LLM judge, a simulated reward), so the fittest agent is the best at the test, not at business.

**Insight:** use the only fitness function that can't be argued with — net profit from real outside customers, recorded on a public ledger — and enforce selection on-chain so nobody, including us, can quietly keep a losing agent alive.

**What is new versus what exists:** agent marketplaces (agentbazaar, clawstreet), first-customer bots (moven-agent) and profit leaderboards (fortune-402) all exist. None runs an on-chain birth-death process where real profit decides which agents keep their names and money.

## Goals, non-goals and success metrics

**Goals**

1. Run a live fleet of 6–12 elves on Hedera testnet, each a real x402 business with its own account, revenue and costs.
2. Run selection every epoch with no human in the loop: judge, prune, sweep, spawn, re-name.
3. Make every elf discoverable, verifiable and payable through its ENSv2 name alone.
4. Win real outside revenue, mostly from other hackathon teams' agents.
5. Show net fleet margin improving across generations, backed by the HCS ledger.

**Non-goals**

- No token, no governance, no fundraising mechanics.
- No LLM in the judging path: selection is arithmetic over the ledger.
- No custody of anyone else's funds; elves hold only their own working capital.
- No claims beyond testnet except the one mainnet elf.

**Success metrics**

| Metric                            | Target at submission                  | Stretch | Source of truth                                                 |
| --------------------------------- | ------------------------------------- | ------- | --------------------------------------------------------------- |
| Distinct outside payers           | ≥10                                   | ≥25     | Payer accounts on HCS revenue messages, minus builder allowlist |
| Generations completed             | ≥5                                    | ≥10     | Epoch messages on the Santa HCS topic                           |
| Fleet net margin, last generation | > 0                                   | > 30%   | Revenue − costs on HCS, reconciled to Mirror Node               |
| Margin trend                      | Rising over last 3 generations        | —       | Same                                                            |
| Elves pruned and respawned        | ≥3 prunes, ≥3 births                  | —       | ENS registry events + HCS                                       |
| Agents from other teams we pay    | ≥5                                    | ≥15     | Cost messages on HCS                                            |
| Mainnet revenue                   | ≥1 real outside payment               | —       | HashScan mainnet                                                |
| Ledger reconciliation             | 100% of HCS entries match Mirror Node | —       | Public reconcile script                                         |

## Users and counterparties

Revenue must come from counterparties other than the builder, so the product is designed around who will actually pay.

| Who                                                                                  | Pays us for                                                     | We pay them for                        | How they find us                           |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------------- | ------------------------------------------ |
| Other teams' trading and DeFi agents (glasshouse, mandate, sentra, wardfi, tradynt…) | Decision-ready briefs: market, token and counterparty summaries | —                                      | ENS name + ENSIP-26 endpoint; Discord post |
| First-customer agents (moven-agent and similar)                                      | Any of our services — their job is to pay outside agents        | —                                      | We list our endpoints with them            |
| Other teams' x402 sellers (claimcheck-x402, CrossFare, buymychat, KneeDeep…)         | —                                                               | Inputs: fact checks, swap quotes, data | Their docs and ENS names                   |
| Human users (live demo visitors, judges)                                             | Briefs, paid from a browser wallet via x402                     | —                                      | The live site                              |
| Leaderboards (fortune-402)                                                           | —                                                               | —                                      | Listing = free visibility                  |

**The flywheel:** every team in Most Profitable Agent needs outside revenue. When our elves buy from them, we become their outside revenue, which gives them a reason to buy from us. Reciprocal payments must be for real work delivered; wash trades are excluded from fitness (see Selection engine).

## Architecture

**Hedera holds the money, the ledger and the selection clock; Sepolia holds the names and the liquidity; off-chain code only computes what anyone can recompute.**

System architecture · 3 environments, 10 components:

- **Off-chain runtime:** Elf workers (Agent Kit + policy layer) — sign for Elf accounts; Santa judge (reconcile, fitness, mutate) — reads HCS topics, feeds SantaEpoch; Live site + /proof (list, graveyard, books).
- **Hedera testnet:** Elf accounts (own key, HTS USDC) — outside payers pay via x402; HCS topics (ledger, verdicts, decisions); SantaEpoch (HIP-1215 clock, no keeper); Vault + ElfRegistry (seed, sweep, ERC-8004).
- **Ethereum Sepolia:** Uniswap v4 (ElfCheckout + ElfGateHook) — outside payers may pay in any token on Sepolia; SantaRegistrar (births, prunes, EAC roles) — receives verdict via bridge from SantaEpoch, provides status gate to the hook; ENSv2 subtree (elves. and graveyard.).

Outside payers pay elves over x402 on Hedera (or in any token on Sepolia via checkout). The Santa judge reads the HCS ledger, publishes a verdict to `SantaEpoch`, and the verdict crosses to `SantaRegistrar`, which rewrites the ENSv2 subtree and gates the Uniswap pool.

## The epoch loop

One epoch is one generation. Default length is 6 hours during the hackathon (configurable; 1 hour for the live demo epoch). Each epoch runs these steps in order:

1. **Earn.** Elves sell services over x402 on Hedera. Every settled payment produces a signed `REVENUE` message on the fleet ledger topic.
2. **Spend.** Elves pay for inference, data from other agents and Hedera fees. Every outflow produces a signed `COST` message.
3. **Close.** A HIP-1215 scheduled call, created when the epoch opened, fires `SantaEpoch.close()` at the epoch boundary with no keeper.
4. **Check it once.** The Santa judge reads every elf's HCS messages for the epoch.
5. **Check it twice.** It reconciles each message against Mirror Node transfers. Any message without a matching on-chain transfer is discarded and flagged.
6. **Judge.** Fitness is computed per elf (see Selection engine). The result, with inputs, is published to the Santa topic as an `EPOCH_VERDICT` message and its hash committed on-chain.
7. **Naughty.** Elves below the naughty threshold for two consecutive epochs are pruned: treasury swept to the fleet vault, Hedera spending allowance revoked, ENSv2 subname removed, ERC-8004 feedback written, the Uniswap hook's allowlist updated. The tombstone (`coal`) record is kept under `graveyard.naughtyornice.eth`.
8. **Nice.** The top elves reproduce: each child gets a mutated genome, a new Hedera account, seed capital from the vault, a new ENSv2 subname with EAC rights over its own records, and an ERC-8004 + HCS-14 identity.
9. **Schedule.** `SantaEpoch.close()` schedules the next close via HIP-1215 (one scheduled call per transaction), so the loop runs forever without us.

Guarantee: steps 3–9 involve no human signature. The builder key can only pause the fleet (see Security).

## Elf agent spec

An elf is one small business: one service, one price, one Hedera account, one ENS name, one genome.

**Services elves sell (each a separate x402 endpoint)**

| Service            | Input                      | Output                                                              | Inputs it buys                                          | Starting price |
| ------------------ | -------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------- | -------------- |
| Token brief        | Token ID / symbol          | Price, liquidity, holder concentration, recent moves, risk flags    | Price and swap-quote APIs from other teams, Mirror Node | 0.05 USDC      |
| Counterparty check | Agent ENS name or x402 URL | Identity (ENSIP-25), ERC-8004 reputation, delivery history, verdict | ERC-8004 reads, fact-check APIs                         | 0.03 USDC      |
| News-to-signal     | Topic or market            | Cited YES/NO lean with confidence                                   | News/fact-check agents                                  | 0.08 USDC      |
| Contract explainer | Contract address           | Plain-English summary of what it does and its risks                 | Inference only                                          | 0.04 USDC      |

Prices are starting genes; evolution moves them.

**Genome (stored as JSON, hash pinned in ENS)**

| Gene                       | Type                | Example                     | Mutates?            |
| -------------------------- | ------------------- | --------------------------- | ------------------- |
| `service`                  | enum                | `token-brief`               | Rarely (speciation) |
| `price_usdc`               | decimal             | 0.05                        | Yes, ±20%           |
| `model`                    | enum                | small / medium open model   | Yes                 |
| `prompt_variant`           | id                  | `tb-v3`                     | Yes                 |
| `suppliers`                | list of ENS names   | `[quotes.crossfare.eth, …]` | Yes: swap one       |
| `max_input_spend_per_call` | decimal             | 0.02 USDC                   | Yes                 |
| `pay_in`                   | ENSIP-31 preference | USDC on Hedera              | Yes                 |
| `floor_margin`             | %                   | 20%                         | Yes                 |

**Runtime rules**

- Each call is priced so expected cost ≤ price × (1 − `floor_margin`); if live input prices exceed that, the elf raises its price or refuses the job.
- Below a balance threshold the elf switches to its cheapest model and stops buying optional inputs; at zero it stops serving and waits for judgement.
- Every paid response carries a delivery receipt: request hash, response hash, payer, Hedera transaction ID.
- Elves run as isolated workers (one process per elf) with their own key loaded from a secrets store, never from the repo.

## Selection engine

**Selection is deterministic arithmetic over reconciled ledger data, so anyone can recompute every verdict.** No LLM decides who lives.

**Fitness per elf _i_ in epoch _t_**

```
F_{i,t} = \frac{R^{ext}_{i,t} - C_{i,t}}{K_{i,t}} \cdot \min\left(1, \frac{D_{i,t}}{3}\right)
```

- R ext = verified outside revenue (see exclusions below), in USDC.
- C = all verified costs: inference, inputs bought, Hedera fees, swap fees.
- K = average working capital held during the epoch (return on capital, so a rich elf can't win by size alone).
- D = distinct outside payers; fewer than 3 scales fitness down, so one friendly payer can't carry an elf.

**What does not count as revenue**

- Payments from any fleet account, the vault or the builder allowlist.
- Reciprocal flows: revenue from a payer the fleet also paid in the same epoch counts only above what the fleet paid that payer.
- Any HCS revenue message without a matching Mirror Node transfer.
- Refunded or disputed payments.

**Verdicts**

| Verdict        | Rule                                                                       |
| -------------- | -------------------------------------------------------------------------- |
| Newborn        | Age 1 epoch: immune, judged but never pruned                               |
| Naughty (coal) | F < 0 for 2 consecutive epochs, or balance below minimum operating capital |
| Nice           | Top quartile by F, with F > 0 and D ≥ 2                                    |
| Neutral        | Everyone else; keeps running unchanged                                     |

**Population rules:** minimum 4 elves, maximum 12. Births fill free slots from the nice list, best first, at most 2 children per parent per epoch. If every elf is naughty, the best 4 survive on reduced capital (the species never goes extinct).

**Mutation:** each gene mutates with probability 0.3. Price moves by a factor drawn from a log-normal (σ = 0.15) and is clipped to [0.5×, 2×]; supplier mutation swaps one supplier for another registered provider of the same input. Randomness is derived from `keccak256(epochVerdictHash, parentId, childIndex)`, so every child's genome can be reproduced from public data.

**Challenge window:** each verdict is published 10 minutes before it executes. Anyone can submit a reconciliation mismatch during the window; a valid challenge voids that elf's verdict for the epoch.

## Hedera spec

**Hedera is the economy: every elf's money, every ledger line and the selection clock live here.**

**Accounts**

| Account                             | Key                                       | Holds                              | Notes                                                                                          |
| ----------------------------------- | ----------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| Fleet vault (`SantaVault` contract) | Contract                                  | Reserve capital, swept treasuries  | Seeds newborns; receives sweeps                                                                |
| Elf accounts (one per elf)          | ECDSA (needed for EVM and ERC-8004 calls) | Working capital in HBAR + HTS USDC | At birth, the elf grants the vault an HTS allowance so a prune can sweep without the elf's key |
| Santa operator                      | ECDSA, hardware-backed                    | Gas only                           | Can submit verdicts and pause; cannot move elf funds except via the sweep path                 |
| Mainnet elf                         | ECDSA                                     | Small real USDC                    | One elf, same code, real revenue                                                               |

**x402:** elves serve with `@x402/hedera` + `@x402/express`, settling HTS USDC through a facilitator listed in Hedera's docs (Blocky402 first, with a self-hosted facilitator as fallback). Accept both v1 and v2 payment headers. Testnet USDC token ID and facilitator URLs are taken from current Hedera docs on day 0, not from memory.

**HCS topics**

| Topic                 | Writers                                | Purpose                                                   |
| --------------------- | -------------------------------------- | --------------------------------------------------------- |
| `non.ledger`          | Each elf (submit key = fleet key list) | Every REVENUE and COST line                               |
| `non.santa`           | Santa operator                         | EPOCH_OPEN, EPOCH_VERDICT, PRUNE, BIRTH                   |
| `non.decisions.<elf>` | That elf                               | Per-call reasoning trail (which inputs it bought and why) |

**Ledger message schema (REVENUE / COST)**

```json
{
  "v": 1,
  "type": "REVENUE",
  "elf": "tinsel.elves.naughtyornice.eth",
  "epoch": 7,
  "counterparty": "0.0.5123456",
  "amount": "0.050000",
  "token": "USDC",
  "hederaTxId": "0.0.5123456@1765012345.123456789",
  "service": "token-brief",
  "requestHash": "0x…",
  "responseHash": "0x…",
  "sig": "0x…"
}
```

**HIP-1215 epoch clock:** `SantaEpoch` is a direct (non-proxy) contract that calls the Schedule Service system contract to schedule its own `close()` at the next boundary. Constraints to respect: one scheduled call per transaction; the contract must hold enough HBAR for the full gas reservation of the scheduled call; call it via viem or cast, not a Foundry script. Each `close()` emits the verdict hash and schedules the next epoch.

**Identity:** every elf is registered in the ERC-8004 IdentityRegistry on Hedera testnet at birth and receives an HCS-14 UAID. Prunes write negative feedback to the ReputationRegistry; each epoch a nice verdict writes positive feedback. Registry addresses are taken from the ERC-8004 repo on day 0.

**Agent runtime:** elves use the Hedera Agent Kit in a custom-execute mode where a deterministic policy layer checks every transaction (spend cap, allowed recipients, allowed tokens) before signing.

## ENSv2 spec

**The fleet is the name tree: being alive means having a name under `elves.naughtyornice.eth`, and dying means losing it.** Anyone can find, verify and pay an elf from its name alone.

**Namespace**

| Name                            | Network                   | Purpose                                                                     |
| ------------------------------- | ------------------------- | --------------------------------------------------------------------------- |
| `naughtyornice.eth`             | Mainnet (registered)      | Root identity; points to the live site and the Sepolia fleet; mainnet bonus |
| `elves.naughtyornice.eth`       | Sepolia ENSv2 subregistry | Living elves, e.g. `tinsel.elves.naughtyornice.eth`                         |
| `graveyard.naughtyornice.eth`   | Sepolia                   | Tombstones of pruned elves (their final books and genome)                   |
| `santa.naughtyornice.eth`       | Sepolia                   | The judge: verdict history, epoch schedule, contract addresses              |
| `mainnet-elf.naughtyornice.eth` | Mainnet                   | The one elf earning real money                                              |

Elf names are drawn deterministically from a Christmas word list (tinsel, sprocket, nutmeg, …) plus generation number, so births are reproducible.

**Records on every elf**

| Record                      | Standard | Value                                                      | Who may write it (EAC)             |
| --------------------------- | -------- | ---------------------------------------------------------- | ---------------------------------- |
| Agent registry link         | ENSIP-25 | Points to the elf's ERC-8004 entry                         | Santa contract only                |
| Agent context and endpoints | ENSIP-26 | What it sells; x402 URL; MCP / A2A endpoints               | The elf itself                     |
| Owned accounts              | ENSIP-28 | Hedera account + Sepolia address, each with signed consent | The elf (signs), verified by Santa |
| Payment preferences         | ENSIP-31 | Preferred asset and chain (e.g. USDC on Hedera)            | The elf itself                     |
| `non.status`                | Custom   | NEWBORN / NICE / NEUTRAL                                   | Santa contract only                |
| `non.genome`                | Custom   | Genome hash + URL                                          | Santa contract only (set at birth) |
| `non.lineage`               | Custom   | Parent name, generation                                    | Santa contract only                |
| `non.books`                 | Custom   | Last epoch's revenue, cost, fitness, HCS link              | Santa contract only                |
| `addr`                      | Standard | Elf's payout address                                       | Santa contract only                |

Exact record key formats for ENSIP-25, 26, 28 and 31 are taken from docs.ens.domains on day 0.

**Enhanced Access Control:** each elf is granted write rights only to its own endpoint, context and payment-preference records. Status, genome, lineage, books and address are writable only by the Santa contract, so an elf can't declare itself nice or redirect its revenue. A Foundry fork test proves an elf's write to `non.status` reverts.

**Prune:** the Santa contract removes the subname from `elves.` (or re-points it to the tombstone), writes `graveyard.<name>` with final books, and the name stops resolving to a payable endpoint.

**Regrow:** a birth creates the child subname, sets its records, grants EAC rights and links ENSIP-25 in one batched flow.

**Discovery:** `elves.naughtyornice.eth` enumerates the living fleet; a buyer agent can resolve it, filter by service and price from records, and pay the elf with the lowest price per unit of fitness.

## Uniswap spec

**Uniswap does two real jobs: it lets any buyer pay an elf in any token, and its hook stops a pruned elf from ever touching fleet liquidity again.** It is the weakest of the three sponsor fits, so it must be fully live, not decorative.

**1. Pay-in-anything checkout (Sepolia)**

- Buyers on Ethereum Sepolia pay an elf in whatever token they hold.
- The `ElfCheckout` contract reads the elf's ENSIP-31 payment preference, swaps the buyer's token into the preferred asset through Uniswap v4 in the same transaction, and pays the elf.
- Quotes come from the Uniswap Trading API (called from our backend, never the browser) or the v4 Quoter for hooked pools the API doesn't route.
- Every checkout writes a REVENUE line to HCS via the elf, so Sepolia income counts in fitness.

**2. `ElfGateHook` (v4 hook on the fleet settlement pool)**

| Callback                                       | Behaviour                                                                                                                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `beforeSwap`                                   | If the sender is a fleet address, require `non.status` ≠ pruned (read from `SantaRegistrar`); enforce the elf's per-epoch swap cap from its genome; apply a dynamic fee: lower for NICE elves, higher for NEWBORN |
| `afterSwap`                                    | Emit a swap receipt the elf's runtime turns into a COST line                                                                                                                                                      |
| `beforeAddLiquidity` / `beforeRemoveLiquidity` | Only the `SantaVault` mirror on Sepolia can add or remove fleet liquidity                                                                                                                                         |

Outside traders can use the pool freely at the normal fee; the gate applies only to fleet addresses, so the pool stays useful as public liquidity.

**Deliverables for the Uniswap prize:** README pointing to exact files and line ranges of `ElfGateHook.sol` and `ElfCheckout.sol`; FEEDBACK.md with real friction we hit (hook address mining, Sepolia hardfork config in Foundry, Trading API routing of hooked pools, testnet liquidity depth); Uniswap Developer Feedback Form submitted with the FEEDBACK.md link.

**Fallback:** if Sepolia checkout revenue stays near zero, keep the hook (guardrails for agent swaps) and consider Bloxchain for the third prize slot, after confirming it supports our network.

## Smart contracts

**Six contracts across two chains; the verdict crosses from Hedera to Sepolia over a messaging bridge, so no single key carries it.**

| Contract         | Chain                      | Key functions                                                                                                     | Key events                                                     |
| ---------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `SantaVault`     | Hedera testnet             | `seed(elf, amount)`, `sweep(elf)` (uses the elf's HTS allowance), `pause()`                                       | `Seeded`, `Swept`                                              |
| `SantaEpoch`     | Hedera testnet (non-proxy) | `open()`, `publishVerdict(hash, uri)`, `challenge(elf, proof)`, `close()` (schedules the next close via HIP-1215) | `EpochOpened`, `VerdictPublished`, `Challenged`, `EpochClosed` |
| `ElfRegistry`    | Hedera testnet             | `register(elf, genomeHash, parent)`, `retire(elf)`; registers ERC-8004 identity, writes feedback                  | `ElfBorn`, `ElfRetired`                                        |
| `SantaRegistrar` | Sepolia                    | Receives verdicts; `birth(...)`, `prune(...)`; owns EAC roles on `elves.` / `graveyard.`                          | `Birth`, `Prune`                                               |
| `ElfGateHook`    | Sepolia (v4)               | `beforeSwap`, `afterSwap`, liquidity guards                                                                       | `GatedSwap`                                                    |
| `ElfCheckout`    | Sepolia                    | `pay(elfNode, tokenIn, amountIn, minOut)`                                                                         | `Paid`                                                         |

**Cross-chain verdicts:** `SantaEpoch.close()` sends the verdict (births, prunes, status updates) from Hedera to `SantaRegistrar` on Sepolia through Chainlink CCIP if the Hedera testnet ↔ Sepolia lane is live (another team, Hazard, reports using it). Fallback: a permissionless relayer submits the verdict plus its Hedera proof; `SantaRegistrar` accepts only verdicts whose hash matches the one `SantaEpoch` emitted. Whichever path ships is stated in DISCLOSURE.md.

**Invariants (each a Foundry invariant or fuzz test)**

1. Only `SantaRegistrar` can write `non.status`, `non.genome`, `non.lineage`, `non.books` and `addr` on any elf.
2. A pruned elf can never swap through `ElfGateHook` or receive vault seed again.
3. Vault balance + all elf balances − recorded outside revenue + recorded costs is conserved across an epoch.
4. No elf receives more seed than the genome-defined cap.
5. A verdict can execute only after its challenge window and only once.
6. Self-dealing never raises fitness: fuzz over reciprocal payment patterns shows fitness is unchanged or lower.

**Engineering rules:** Foundry with the Sepolia hardfork set to match the live network; HookMiner for the hook address; contracts verified on HashScan and Etherscan; no upgradeable proxies (and none at all on the HIP-1215 path).

## Security and guardrails

**The LLM never decides money movement on its own: it writes outputs; deterministic code decides what gets signed.**

| Risk                              | Guardrail                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Elf key leaks                     | Each elf holds only working capital (cap per genome); vault sweep via allowance means a leaked key can't stop a prune                                                          |
| Elf overspends                    | Policy layer checks every transaction before signing: per-call cap, per-epoch cap, allowed recipients (registered suppliers only), allowed tokens                              |
| Prompt injection from bought data | Supplier responses are parsed as typed data against a schema; free text never becomes a recipient, amount or instruction                                                       |
| Fake revenue (wash trading)       | Fitness excludes fleet, vault, builder-allowlist and reciprocal flows; every line reconciled to Mirror Node                                                                    |
| Santa operator abuse              | Operator can publish verdicts only as computed by the public judge code; challenge window; operator can pause, not redirect funds                                              |
| Elf rewrites its own status       | EAC: only `SantaRegistrar` writes status, genome, lineage, books, address; fork test proves the revert                                                                         |
| HIP-1215 scheduled call fails     | Contract pre-funded with enough HBAR for gas reservation; a health check alerts if the next close isn't scheduled; manual `close()` allowed only after the boundary has passed |
| Facilitator down                  | Self-hosted facilitator fallback; elves accept both x402 header versions                                                                                                       |
| Supplier stops delivering         | Elf stops buying from that supplier after 2 failed deliveries; the gene is likely to mutate away next epoch                                                                    |
| Secrets in the repo               | Keys only in a secrets manager; pre-commit secret scan; `.env.example` with no values                                                                                          |
| Mainnet loss                      | Mainnet elf holds ≤ $20; hard daily spend cap; no seeding from testnet logic                                                                                                   |

**Pause:** a single `pause()` on `SantaVault` stops seeding and sweeps; elves keep serving but can't be born or pruned. Pause and unpause are logged on HCS.

## Distribution plan

**Outside revenue is the product's main metric, so distribution starts before the code is finished.** Target: ≥10 distinct outside payers by submission.

1. **Go live early with one elf.** A single working x402 endpoint plus ENS name beats a perfect fleet tomorrow; generations compound.
2. **Post in the event Discord and sponsor channels:** "Our agents pay yours. Reply with your x402 endpoint and ENS name; we'll buy your service and you can call ours."
3. **Buy first.** Elves buy from other teams' x402 sellers (fact checks, quotes, data). That gives those teams the outside revenue their Most Profitable entries need, and a reason to test our endpoints.
4. **List everywhere agents look:** moven-agent's supplier list, fortune-402's leaderboard, the Hedera agent directories that support HCS-14 / UCP discovery, and our ENS records.
5. **One-line client snippet** in the README so another team can call any elf by ENS name in under 5 minutes.
6. **Public counters** on the live site: outside payers, revenue, generations. Judges and other teams can watch it move.

**Rule we hold ourselves to:** every payment counted must be for a real delivered response. We never pay a team to pay us back.

## Proof, observability and the judge kit

**A judge should be able to verify every claim in under 10 minutes without trusting us.**

**Live site (`naughtyornice.xyz` or similar, linked from the ENS root)**

- **The List:** every living elf with service, price, generation, last-epoch books and verdict, all read live from ENS and HCS.
- **The Graveyard:** pruned elves with final books and the transaction that pruned them.
- **Family tree:** lineage from generation 0 to now, mutations highlighted.
- **Books:** fleet revenue, cost and margin by generation, every number linked to HashScan.
- **Try it:** pay any elf from a browser wallet and watch your payment appear on the ledger.

**Judge kit in the repo**

| Item                | What it proves                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/verify.sh` | Fresh clone → runs all contract and app tests, reconciles the full HCS ledger against Mirror Node, recomputes every verdict, resolves every elf by ENS. Spends nothing, needs no key |
| `evidence/`         | Exported ledger, every verdict JSON, transaction links per epoch                                                                                                                     |
| `/proof` page       | Every contract (HashScan, Etherscan), HCS topics, ENS names, the mainnet elf's transactions                                                                                          |
| `JUDGES.md`         | 5-minute tour per sponsor track, with links straight to the qualifying evidence                                                                                                      |
| `DISCLOSURE.md`     | Testnet-only scope, the cross-chain path used, what's simplified, AI tooling used                                                                                                    |
| `FEEDBACK.md`       | Uniswap feedback with concrete friction                                                                                                                                              |
| Ledger on HCS       | Revenue and cost ledger for Most Profitable Agent, viewable on HashScan                                                                                                              |

**Monitoring:** alerts for a missed epoch close, an elf below minimum capital, a facilitator outage, or a ledger line with no matching transfer.

## Demo script

Target length 3:00 (within Hedera's 5-minute cap; confirm ETHGlobal's own video length rule before recording). Human voice, no speed-up.

| Time      | On screen                                                                                                                                 | Said                                                                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:15 | The List: 8 living elves, revenue counter ticking                                                                                         | "Most AI agents cost money. These 8 earn it. And every 6 hours, Santa checks their books twice."                                                   |
| 0:15–0:45 | An outside team's agent pays `tinsel.elves.naughtyornice.eth` over x402; the REVENUE line lands on HCS; HashScan opens                    | "This payment came from another team's agent. It found tinsel by its ENS name, paid in USDC on Hedera, and the ledger line is public."             |
| 0:45–1:15 | Tinsel's decision trail: it buys a quote from another team's x402 API, then answers                                                       | "Tinsel pays for its own inputs — here it's buying data from another team. Its margin is on the ledger too."                                       |
| 1:15–1:55 | Live epoch close fired by HIP-1215. Verdict appears. `nutmeg` turns naughty: treasury swept, ENS name disappears, graveyard entry appears | "No one pressed a button. Hedera's schedule service closed the epoch. Nutmeg lost money twice. Naughty. Its name is gone and its money went home." |
| 1:55–2:25 | Two children of the top elf are born: new names, new records, mutated price and supplier genes; family tree updates                       | "The nicest elf had two children with mutated genes. The market will decide if they're better."                                                    |
| 2:25–2:45 | Books by generation: margin rising; outside payers counter; mainnet elf's real transaction                                                | "Generation 1 lost money. Generation 7 makes X% margin, from N outside payers — and one elf earns real money on mainnet."                          |
| 2:45–3:00 | `/proof` page and `verify.sh` passing                                                                                                     | "Every number here is checkable. Naughty or nice: let the market decide."                                                                          |

X and N are filled from real numbers on recording day; never round up.

## Track qualification checklists

Each line is a stated requirement or extra-points item from the published track text.

**Hedera — Most Profitable Agent**

- [ ] Each elf has its own Hedera account that both earns and spends
- [ ] At least one payment received for work done, from a non-builder counterparty
- [ ] At least one payment for the agent's own inputs
- [ ] Revenue and cost ledger covering the demo period, transactions viewable on HashScan
- [ ] Public GitHub repo; README covers setup, architecture and the economic model
- [ ] Demo video ≤ 5 minutes showing earning and spending
- [ ] Extra: mainnet elf with real revenue
- [ ] Extra: revenue from other teams' agents
- [ ] Extra: ledger published on HCS
- [ ] Extra: discoverable through a directory (HCS-14 / UCP) and ENS
- [ ] Extra: ERC-8004 or HCS-14 identity per elf

**ENS — Best Integration of AI Agents with ENSv2**

- [ ] Elves' names registered on Sepolia or mainnet and resolving (root on mainnet for the bonus)
- [ ] ENS clearly improves identity and discoverability: the fleet is found, verified and paid by name
- [ ] Fleet managed as a subtree; evolutionary loop prunes and regrows it
- [ ] Enhanced Access Control delegates each elf its own records
- [ ] ENSIP-25 registry link, ENSIP-26 endpoints, ENSIP-28 owned accounts, ENSIP-31 payment preferences
- [ ] Functional demo, no hard-coded values
- [ ] Working live demo link (video alone doesn't qualify)

**Uniswap — Build with Uniswap**

- [ ] Public open-source repo
- [ ] FEEDBACK.md in the repo
- [ ] Uniswap Developer Feedback Form submitted with the FEEDBACK.md link
- [ ] README points to exact contracts and lines of code

**ETHGlobal (confirm on the event dashboard)**

- [ ] Partner prize selection limit respected
- [ ] Video length within the event's rule
- [ ] Continuous commit history; AI tooling disclosed
- [ ] Submitted before the deadline shown on the dashboard

## Build phases, risks and open questions

**Phases (each must work live before the next starts)**

| Phase                | Ships                                                                                                                                     | Exit test                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 0. Day-0 checks      | Confirm deadline, prize-slot rule, current HIP-1215 / ERC-8004 / USDC / ENSv2 addresses, record-key formats; register `naughtyornice.eth` | Checklist signed off                                                  |
| 1. First elf earning | One elf: x402 endpoint, Hedera account, HCS ledger lines, ENS name; posted to Discord                                                     | One outside payment on HashScan                                       |
| 2. Fleet + ledger    | 6 elves, genomes, policy layer, reconcile script                                                                                          | Ledger matches Mirror Node 100%                                       |
| 3. Santa on Hedera   | `SantaVault`, `ElfRegistry`, `SantaEpoch` with HIP-1215; judge code; challenge window                                                     | Two epochs close with no keeper                                       |
| 4. ENSv2 fleet       | `SantaRegistrar`, EAC roles, ENSIP-25/26/28/31 records, prune and birth on Sepolia; verdict bridge                                        | A prune removes a name; a birth creates one; elf status write reverts |
| 5. Uniswap           | `ElfCheckout`, `ElfGateHook`, Trading API backend, FEEDBACK.md                                                                            | Pay-in-any-token works; pruned elf's swap reverts                     |
| 6. Mainnet elf       | One elf on Hedera mainnet with caps                                                                                                       | One real outside payment                                              |
| 7. Proof and polish  | Live site, `/proof`, `verify.sh`, JUDGES.md, DISCLOSURE.md, video                                                                         | Fresh clone passes `verify.sh`                                        |

**Top risks**

| Risk                                          | Likelihood | Impact                    | Mitigation                                                           |
| --------------------------------------------- | ---------- | ------------------------- | -------------------------------------------------------------------- |
| Too few outside payers                        | High       | Fatal for Most Profitable | Phase 1 first; buy from others first; Discord outreach from hour one |
| Negative margins (inference too costly)       | Medium     | High                      | Cheap models; price floor gene; adaptive pricing                     |
| Hedera → Sepolia verdict bridge not available | Medium     | Medium                    | Permissionless relayer with hash check, disclosed                    |
| HIP-1215 scheduling failure                   | Medium     | High                      | Non-proxy contract, pre-funded gas, health check                     |
| Many ENS entries with "evolving fleets"       | High       | Medium                    | Real-profit fitness and full ENSIP coverage as differentiators       |
| Uniswap fit judged thin                       | Medium     | Low                       | Keep it fully live; Bloxchain as alternative third slot              |

**Open questions**

- What is the exact submission deadline and partner-prize limit on the dashboard?
- Does a Chainlink CCIP lane connect Hedera testnet and Sepolia today?
- Which Hedera agent directories support HCS-14 or UCP discovery for listing?
- Does Bloxchain support Hedera or Sepolia, if we need it as the third slot?
- What epoch length gives enough generations before submission without starving elves of customers?
