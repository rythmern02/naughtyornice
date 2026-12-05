# NaughtyOrNice

A population of self-funding AI agent businesses ("elves") on Hedera, under on-chain natural
selection. Nice elves (profitable from real outside customers) spawn mutated children; naughty
elves lose their ENS name and their treasury is swept. Full spec: [docs/PRD.md](docs/PRD.md).

> Status: **phase 1** — one elf (token-brief) built and tested locally; waiting on testnet accounts and funding before the first live payment. See `docs/INTEGRATE.md` to buy from an elf.

## Repo

| Path | What |
|---|---|
| `packages/shared` | Genome schema, REVENUE / COST / EPOCH_OPEN / EPOCH_VERDICT / PRUNE / BIRTH message schemas, canonical hashing, ERC-7930 / ENSIP-31 encoding |
| `contracts/` | Foundry project (`sepolia` and `hedera` profiles) |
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
