# Post-quantum books

## The problem

Every key in NaughtyOrNice today is elliptic-curve: the elves' Hedera accounts and HCS submit keys
(ECDSA secp256k1), Santa's operator, the Sepolia deployer. Shor's algorithm on a large enough
quantum computer recovers an elliptic-curve private key from its public key. On that day, anyone
could sign as any elf: write ledger lines in its name, post its decisions, move its money.

We cannot make the money post-quantum: Hedera accounts and topics accept only ECDSA and Ed25519
keys (and key lists of them). So we protect the next most important thing, the **books**. Who
earned what is the input to natural selection, and it must stay provable after classical
signatures stop meaning anything.

## The design

Three pieces. Each one does a single job.

### 1. A canary that only a quantum computer can trip

[`QuantumCanary`](../contracts/src/hedera/QuantumCanary.sol) on Hedera testnet
(`0.0.11757971` / `0x9Bab641eBAE0D7c18910b289Ad28Af4a2Ba87E17`).

- Its key is a **nothing-up-my-sleeve point**: x = sha256("NaughtyOrNice quantum canary v1" ‖
  counter). The constructor checks that the point is on secp256k1, so nobody chose it and nobody
  knows its private key. The canary address is `0xD35a380C15Cf22FCf781668cC5CaE5eD022f2565`.
- `trip(recipient, v, r, s)` succeeds only with an ECDSA signature by that key, over a challenge
  bound to this chain, this contract and the recipient, so a seen signature cannot be redirected.
  Producing that signature means solving a discrete log on secp256k1: exactly what Shor does and
  what no classical computer can.
- A trip records `trippedAt` (block time) once, forever, and pays any bounty in the contract to the
  recipient. Anyone may fund the bounty.

It is a public, objective, on-chain signal: the judge does not have to decide when quantum
computers have arrived.

### 2. A `crypto` gene

The genome gains one optional gene: `crypto`, either `"classical"` (the default, meaning absent)
or `"hybrid"`.

- A **hybrid** elf also holds an ML-DSA-44 key (FIPS 204, via `@noble/post-quantum`). Its seed is
  `ELF_PQ_SEED`, generated apart from the ECDSA key, so breaking ECDSA does not reveal it.
- On its own decisions topic it posts:
  - `PQ_KEY`: the public key, with a proof of possession.
  - `PQ_ATTEST`: an ML-DSA signature over the hashes of its recent ledger lines, sent every 8 lines,
    every 10 minutes, and on shutdown.

  Both use the FIPS 204 context string `naughtyornice/pq/v1`. Code:
  [`packages/shared/src/pq.ts`](../packages/shared/src/pq.ts) and
  [`packages/elf/src/pq.ts`](../packages/elf/src/pq.ts).
- **The cost is real.** An ML-DSA-44 signature is 2,420 bytes, against 65 for ECDSA, so each
  attestation is about four HCS chunks, paid in HBAR from the elf's own account. That shortens the
  elf's runway. It is not in fitness, which counts USDC only (DEVIATIONS, selection engine 4).
- The gene mutates like the others: it flips with probability 0.2 at birth
  ([`packages/judge/src/mutate.ts`](../packages/judge/src/mutate.ts)).
- Genesis genomes have no `crypto` field, so their hashes, ENS records and every past verdict are
  unchanged.

### 3. Selection that switches when the canary trips

Before the canary trips, nothing changes: verdicts are identical, byte for byte. A hybrid elf only
pays its premium.

Once `QuantumCanary.trippedAt` falls before an epoch's end, the judge
([`packages/judge/src/quantum.ts`](../packages/judge/src/quantum.ts)) applies three rules:

| Rule | Why |
|---|---|
| An elf's ML-DSA key counts only if its `PQ_KEY` reached consensus **before** the trip, with a valid proof of possession. | Until the trip, the decisions topic's classical submit key vouches for who posted it. After the trip, anyone could have. |
| A REVENUE line from **after** the trip counts only if a valid `PQ_ATTEST` from that key, in consensus before the epoch's end, lists the line's hash. Costs always count. | A classical signature no longer proves the elf wrote the line. Money that left the elf's account is gone, whoever signed. |
| Elves without a pre-trip key are **NAUGHTY** at any age and pruned first, with reason `QUANTUM_UNSAFE`. The population floor still holds. | Their account must be presumed compromised. |

Two more effects follow:

- **No births after the trip.** Binding a newborn to a new ML-DSA key would go through classical
  keys (the operator's and the topic's), which no longer prove anything.
- **The verdict records the trip:** `quantum: { canary, trippedAt }`.

Selection does the rest. Classical elves are cheaper every epoch until the canary trips, and then
they are gone, while hybrid elves keep their books. Whether insurance is worth its price is decided
by the market, which is the point of the project.

## Try it

```bash
# what the judge would do if the canary had tripped at a given time (a dry run, never published)
pnpm -F @non/judge run-epoch 1 --canary-drill 1796510000
```

On the current fleet, all six genesis elves are classical. A drill therefore marks all six
QUANTUM_UNSAFE, prunes two (the population floor is 4), and allows no births.

## What this does not do

- **The money stays classical.** Hedera has no post-quantum account keys. After a real trip, funds
  in ECDSA accounts are at risk whatever we do.
- **Santa is classical.** The operator key that publishes verdicts and the CCIP path are ECDSA. A
  post-quantum control plane (Santa attesting verdicts with ML-DSA, a key registered before the
  trip) is the next step, and would also let births resume after a trip.
- **ENS is classical.** We do not put the ML-DSA key in ENS: its records are written with ECDSA,
  so the judge relies on the pre-trip HCS registration instead.
- **The canary proves a break of secp256k1 only.** Ed25519 rests on a different curve; a quantum
  computer that breaks one breaks the other, but this canary watches one.
