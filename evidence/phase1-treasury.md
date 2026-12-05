# Phase 1 treasury movements (operator actions, not elf revenue or cost)

These moved money but are not service sales or input purchases, so they are not REVENUE/COST
lines on `non.ledger`. Listed here so every movement on the elf's account is accounted for.

| When (UTC) | From | To | Amount | Tx | Why |
|---|---|---|---|---|---|
| 2026-12-05 | Circle faucet `0.0.11920` | tinsel `0.0.11746790` | 20 USDC | Mirror: `0.0.11746790` transactions | Working capital for input purchases |
| 2026-12-05 | fee payer `0.0.11746797` | test buyer `0.0.11746976` | 5 HBAR | `0.0.11746797@1796480929.332101668` | Create a test buyer we control |
| 2026-12-05 | tinsel `0.0.11746790` | test buyer `0.0.11746976` | 1 USDC | `0.0.11746790@1796481580.064590770` | Top-up so the test buyer could pay; faucet was slow |

**Honesty note:** the first paid call (`phase1-first-paid-call.json`) was made by the test buyer with
USDC that came from tinsel's own balance. It proves the x402 + ledger + reconcile path end to end,
but it is wash revenue. The phase 1 exit gate needs a payment from an account we do not control.
