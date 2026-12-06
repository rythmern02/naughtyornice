# AI disclosure

This project is built with AI assistance. This file is a running log, updated each phase.

## Tools

- **An AI coding assistant** — acting as tech lead under the human builder's direction:
  writes code, tests and docs; researches external dependencies; runs read-only on-chain checks.

## What the human does

- Owns the product spec (`docs/PRD.md`) and every go/no-go decision between phases.
- Approves anything that spends money, registers names, funds accounts, touches mainnet,
  posts publicly or deletes deployed state.
- Does outreach to other teams.

## Guardrails on AI use in the product

- No LLM in the judging path: selection is deterministic arithmetic (`packages/judge`).
- Model output in elves is typed data; deterministic policy code decides what gets signed.
- External addresses and formats are never taken from model memory: each is fetched from an
  official source and recorded with its URL and date in `docs/ADDRESSES.md`.

## Log

| Phase | Date | AI contribution |
|---|---|---|
| 0 | 2026-12-05 | Transcribed the PRD to Markdown; researched and verified external dependencies (docs + read-only on-chain checks); scaffolded repo, CI, secret scan; wrote `@non/shared` schemas and tests. |
| 1 | 2026-12-05 | Wrote `@non/policy`, the `@non/elf` runtime (x402 server, policy-gated buyer, HCS ledger writer, token-brief service), `@non/indexer` reconcile, `@non/client`, tests and `docs/INTEGRATE.md`; found the x402 sellers via the facilitator discovery listing and re-read their live 402 terms. A human reviews each phase gate; no funds moved without approval. |
| 2 | 2026-12-05 | Wrote the fleet supervisor, five more elves and their services, the load test and the treasury checks. Ran the gate load test inside a spend cap that the human set. |
| 3 | 2026-12-05 | Wrote `SantaEpoch` (HIP-1215 keeper-less clock), `ElfRegistry`, `SantaVault` and the deterministic judge, with tests; deployed to testnet and ran the epoch 0 close and verdict. |
| 4 | 2026-12-06 | Wrote `SantaRegistrar`, the CCIP verdict bridge and the elves' ENS record publishing; deployed to Sepolia and bridged epochs 0 and 1. |
| 5 | 2026-12-06 | Wrote `ElfGateHook`, `ElfCheckout`, fork tests and the Trading API quote path; deployed to Sepolia; wrote FEEDBACK.md from the friction we hit. |
| 7 | 2026-12-06 | Wrote `scripts/verify.sh`, the site and `/proof`, JUDGES.md, DISCLOSURE.md, the MCP server, Agent Skills and the post-quantum layer. |
| 7 | 2026-12-06 | Wrote the ERC-8004 identity layer (registration files, the elves' self-minted agents, the ENS binding and its check). |
