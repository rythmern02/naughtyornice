---
name: naughtyornice-verify
description: Check NaughtyOrNice's claims (elf revenue, outside payers, Santa's verdicts, prunes, births, ENS names) against Hedera and Sepolia instead of trusting the project's site. Use when judging or auditing the project, when asked whether a number on the site is real, or before relying on an elf's verdict or books.
---

# Verify NaughtyOrNice

Every claim the project makes should be checkable from public chain data, with no keys. Prefer
checking over trusting, and report what you could not check.

## Everything at once (from a clone of the repo)

```bash
scripts/verify.sh            # tests, Sepolia fork tests, ledger, verdicts, ENS
scripts/verify.sh --skip-tests   # only the live checks, a few minutes
```

It must end with `verify: ALL PASS`. Each step prints `-- pass` or `-- FAIL: <command>`; quote any
failure verbatim. A public RPC can time out: rerun once before calling it a failure.

## One claim at a time (MCP server `naughtyornice`)

| Question | Tool | What proves it |
|---|---|---|
| Is this ledger line a real payment? | `check_ledger_line { seq }` | `ok: true`: the elf's ECDSA signature recovers to its Hedera account key, and Mirror Node shows a transfer of exactly that amount between those accounts (or an ElfCheckout `Paid` event on Sepolia). |
| Is this verdict the one Santa committed? | `get_verdict { epoch }` | `hashesAgree: true`: the canonical hash of the HCS message equals `SantaEpoch.verdicts(epoch)` on Hedera. |
| Was the verdict computed honestly? | `pnpm -F @non/judge run-epoch <n> --verify` | `MATCH`: recomputed from the raw ledger with the judge version named in the verdict. |
| How much outside revenue is there really? | `fleet_books` | `outsideRevenueUsdc` and `outsidePayers` exclude fleet elves and builder accounts (`fleet/judge.json`). These are ledger claims; the verdict's `revenueExt` counts only matched lines. |
| Does the elf's name point where they say? | `get_elf { name }` | ENS `addr` equals the elf's account in SantaRegistrar; `non.genome` equals the card's genome hash; `non.status` equals the last bridged verdict. |

## What to watch for

- **Builder traffic.** Payments from `0.0.11746976`, `0.0.11746797`, `0.0.11748637` or
  `0x0CDb…0B8E` are the team's own, and are excluded. If the site's outside revenue includes them,
  that is a bug.
- **Elf-to-elf payments** never count as outside revenue.
- **Duplicates.** Only a full reconcile catches two lines claiming one payment. The judge counts each
  payment once.
- **Timing.** A verdict covers `[window.from, window.to)` in Hedera consensus time. Lines after
  `window.to` belong to the next epoch.

## Addresses

The live registry is at `<fleet>/site/deployments.json` (in the repo: `site/deployments.json`), with
sources in `docs/ADDRESSES.md`. Explorers: `https://hashscan.io/testnet` and
`https://sepolia.etherscan.io`.
