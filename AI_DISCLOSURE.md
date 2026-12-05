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
