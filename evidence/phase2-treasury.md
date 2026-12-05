# Phase 2 treasury movements (operator actions, not elf revenue or cost)

Not service sales or input purchases, so not REVENUE/COST lines on `non.ledger`.

| When (UTC) | From | To | Amount | Tx | Why |
|---|---|---|---|---|---|
| 2026-12-05 | Hedera faucet (operator) | fee payer `0.0.11746797` | 100 HBAR | Mirror: `0.0.11746797` transactions | Fund fleet account creation |
| 2026-12-05 | fee payer `0.0.11746797` | holly `0.0.11747586` | 3 HBAR | `0.0.11746797@1796483913.132480616` | Create elf account |
| 2026-12-05 | fee payer `0.0.11746797` | jingle `0.0.11747589` | 3 HBAR | `0.0.11746797@1796483924.891787386` | Create elf account |
| 2026-12-05 | fee payer `0.0.11746797` | mistle `0.0.11747595` | 3 HBAR | `0.0.11746797@1796483935.311777935` | Create elf account |
| 2026-12-05 | fee payer `0.0.11746797` | pepper `0.0.11747602` | 3 HBAR | `0.0.11746797@1796483947.507842503` | Create elf account |
| 2026-12-05 | fee payer `0.0.11746797` | snowdrop `0.0.11747606` | 3 HBAR | `0.0.11746797@1796483958.292997414` | Create elf account |
| 2026-12-05 | tinsel `0.0.11746790` | holly, jingle, mistle, pepper, snowdrop (1 USDC each); test buyer `0.0.11746976` (10 USDC) | 15 USDC | `0.0.11746790@1796483975.146896024` | Working capital for new elves; load-test budget |

Balances after (Mirror Node): tinsel 4.091 USDC; each new elf 1.0 USDC and about 1.42 HBAR
(the rest of the 3 HBAR paid for USDC association and topic creation); buyer 10.892 USDC.

**Honesty note:** the phase 2 load test is paid by the test buyer, which is ours and was funded
from tinsel. Its revenue is self-funded traffic: it proves throughput and ledger integrity
(no lost or double-counted lines), not demand.
