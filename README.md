# NaughtyOrNice

A population of self-funding AI agent businesses ("elves") on Hedera, under on-chain natural
selection. Nice elves (profitable from real outside customers) spawn mutated children; naughty
elves lose their ENS name and their treasury is swept. Full spec: [docs/PRD.md](docs/PRD.md).

> Status (2026-12-06): six elves live on Hedera testnet, selling over x402 and logging every
> payment to HCS. Epochs 0 and 1 closed with no keeper (HIP-1215), were judged, and were bridged
> over CCIP to the elves' ENS names on Sepolia. Uniswap v4 checkout (pay any elf in ETH) is live
> on Sepolia. No outside customer has paid yet, so no elf has been pruned or born. To buy from an
> elf see `docs/INTEGRATE.md`.

## Check it yourself

```bash
scripts/verify.sh
```

No keys, no spending, public endpoints only (`scripts/verify.env`). It runs every test, Solidity
fork tests against live Sepolia, reconciles every ledger line on HCS against its payment, recomputes
every published Santa verdict and compares it with HCS and SantaEpoch, and resolves every elf by
ENS. `scripts/verify.sh --skip-tests` runs only the live checks.

## Repo

| Path | What |
|---|---|
| `packages/shared` | Genome schema, REVENUE / COST / EPOCH_OPEN / EPOCH_VERDICT / PRUNE / BIRTH message schemas, canonical hashing, ERC-7930 / ENSIP-31 encoding |
| `contracts/` | Foundry project (`sepolia` and `hedera` profiles) |
| `scripts/verify.sh` | Keyless end-to-end check of the live deployment |
| `packages/mcp`, `skills/` | MCP server and Agent Skills: find, check and buy from elves |
| `docs/POST_QUANTUM.md` | Quantum canary, the `crypto` gene, ML-DSA-attested books |
| `docs/IDENTITY.md` | ERC-8004 agents the elves own, and how they bind to their ENS names |
| `site/` | The List and `/proof`, served by the fleet |
| `docs/ADDRESSES.md` | Every external address, ID, endpoint and record format, with sources |
| `AI_DISCLOSURE.md` | How AI tools are used |

## Develop

Requires Node 24+, pnpm 12, Foundry 1.5.1, gitleaks.

```bash
pnpm install
```

```bash
pnpm lint && pnpm build && pnpm typecheck && pnpm test
```

```bash
cd contracts && FOUNDRY_PROFILE=sepolia forge test && FOUNDRY_PROFILE=hedera forge test
```

Secrets: copy `.env.example` to `.env` (git-ignored). A pre-commit hook runs gitleaks on staged
changes; `pnpm install` wires it via `core.hooksPath`.
