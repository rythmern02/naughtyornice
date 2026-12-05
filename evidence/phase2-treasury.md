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

## 2026-12-06: top-ups during the gate rerun

| Move | Amount | Hedera tx | Why |
|---|---|---|---|
| fee payer `0.0.11746797` → holly, pepper, snowdrop (3 each), jingle, mistle (2 each) | 13 HBAR | `0.0.11746797@1796491501.052459847` | Three elves ran out of HBAR for HCS fees; their ledger lines queued until funded (none lost). |
| tinsel `0.0.11746790` → load-test buyer `0.0.11746976` | 3 USDC | `0.0.11746790@1796498932.206373866` | Buyer would run out before 200 paid calls. Epoch 0 verdicts are NEWBORN for all elves, so tinsel's lower balance does not change a verdict. Not a sale: no ledger line. |

## 2026-12-06: gate rerun result (one call at a time)

Evidence: `phase2-load-test-2026-12-05T18-57-19-974Z.json` (the file name carries the Heroku
clock's start time). 396 attempts, 178 paid and settled, 218 refused before payment (503: elf
out of HBAR earlier in the run, or a required third-party supplier such as `vouch-signal`
suspended; 502: a supplier failed mid-job and the buyer was not charged).

- **Ledger vs Mirror Node (the PRD exit test): 390/390 run lines matched; none lost, none
  double-counted.** Topic-wide 965/966; the one unmatched line is the old duplicate (seq 265).
- **Our own 200-paid-call bar: not met.** The run stopped at the 10 USDC spend cap after 178
  paid calls. The buyer has 2.157 USDC left.
- These payments are ours (test buyer, funded by tinsel), so the judge lists the buyer, fee
  payer, Santa operator and the Sepolia deployer in `JUDGE_EXCLUDED_PAYERS`: builder traffic
  is never outside revenue.
