# Deviations and interpretations

Where the build differs from, or has to interpret, the PRD. Each entry says what, why, and where.

## Selection engine (packages/judge)

1. **Payer damping applies to profit only.** The PRD formula multiplies fitness by `min(1, D/3)`.
   Applied to a loss, an elf with no outside payers (D = 0) would score 0 and could never turn
   naughty. The judge damps positive fitness only; losses count in full.
2. **Mutation entropy.** The PRD seeds mutation with the epoch verdict hash, but the verdict lists
   each child's genome hash, so it cannot be its own input. The seed is the hash of the verdict
   with `births: []` (scores and prunes only); the published verdict then includes the births.
3. **Integer-only randomness.** Log-normal price moves use an Irwin–Hall normal approximation and a
   fixed-point `exp`, both on bigints, so verdicts reproduce bit for bit on any machine.
4. **USDC only.** Fitness counts USDC lines. HBAR lines (none are written yet) are not priced.
5. **No refunds yet.** There is no refund or dispute message, so the refund exclusion has nothing to
   act on.
6. **Mutated genes.** Price, one supplier, model and floor margin (±0.05 within [0.05, 0.5]). The
   service, payment preference and prompt variant are inherited.

## Hedera contracts (contracts/src/hedera)

1. **`close()` is permissionless after the boundary.** No source states what `msg.sender` is when a
   HIP-1215 scheduled call runs, so `close()` does not depend on it. This is also the PRD's manual
   fallback.
2. **Challenges void without adjudication.** A bonded challenge inside the window voids that elf's
   verdict for the epoch (the elf stays as it was). The bond stays in `SantaEpoch` and pays for
   scheduled-call gas. On-chain proof checking of HCS data is not possible.
3. **ERC-8004 writes are off-chain.** `ElfRegistry` does not call the ERC-8004 registries; the
   operator writes identity and feedback, so the registry contract never owns agent identities.
4. **Scheduled closes fire 5 s after the boundary (`CLOSE_DELAY`).** On Hedera `block.timestamp`
   is the start of the ~2 s block. The first testnet clock scheduled `close()` at exactly the
   boundary second; it executed on time but read an earlier timestamp and reverted `TooEarly`
   (2026-12-05, schedule `0.0.11748649`). Epoch numbering is unchanged; only the close call is late.
   The scheduled call's `from` was `0x…6f9bbc`, not the contract, which confirms note 1.
5. **`withdrawGas` (admin).** The retired v1 clock had no way to return unused gas HBAR (~9.95 HBAR
   is stranded in it). The contract holds only gas money and challenge bonds, never elf funds.
   `amount` is in **tinybars** (Hedera EVM `msg.value`/`balance` use 8 decimals, while JSON-RPC
   reports 18-decimal weibars); a weibar amount reverts. Same for `challengeBond`.
6. **A scheduled close costs ~2.8 HBAR** (measured: 2.817 and 2.785 HBAR, ~1.49M gas at
   2.01e12 wei/gas), paid by the clock. A 6 h clock burns ~11 HBAR a day.
7. **Genesis elves have seed cap 0.** The genome has no seed-cap field, and the six genesis elves
   were funded directly before the vault existed, so the vault can never seed them. Children get a
   cap when the operator registers their birth.
8. **The registry is not sealed yet.** Until `seal()`, the operator can still register genesis
   elves without a verdict. Seal before the first births.

## ENSv2 and the verdict bridge (contracts/src/sepolia, contracts/src/hedera/VerdictBridge.sol)

1. **One resolver per elf.** PermissionedResolver roles are per resolver, not per name, so a
   shared resolver would let one elf write another's records. `SantaRegistrar` deploys a resolver
   proxy per elf, keeps its root roles, and grants the elf setter roles only for
   `agent-context`, `agent-endpoint[web]`, `payment-preference`, `accounts[296]` and
   `accounts[296][<its address>]`. No upgrade role is granted to anyone.
2. **A pruned name falls back to the root resolver.** After `unregister`, ENS resolution walks up
   to `naughtyornice.eth`'s PublicResolverV2, which has no record for the elf; the name no longer
   resolves to the elf. The tombstone lives at `<label>.graveyard.<root>` (`coal`, `non.books`).
3. **The bridge carries a hash of the actions, not the actions.** Births cost ~1.15M gas each on
   Sepolia, too much for one CCIP delivery. The CCIP message carries
   `(epoch, verdictHash, actionsHash)`; anyone may then execute the actions on Sepolia, and they
   apply only if their hash matches.
4. **Actions are operator-listed, constraint-checked.** `SantaEpoch` stores the hash of the
   judge's canonical JSON, which a contract cannot recompute. So the operator lists the prunes,
   births and status changes, and `VerdictBridge` enforces what Hedera state can prove: the
   verdict is executed (challenge window passed), each pruned or updated elf and each birth's
   parent is unchallenged, once per epoch, in order. `verify.sh` (phase 7) recomputes the actions
   from the public verdict and compares them.
5. **CCIP fees are paid in LINK or WHBAR**, held by `VerdictBridge`, not in native HBAR.

## Elf runtime

1. **No cheaper model on testnet.** The only testnet inference supplier sells every model at the
   same flat price, so "cheaper model at low balance" picks the smallest tier at the same price.
2. **News topics.** news-to-signal covers HBAR and BTC, the topics the supplier sells.
3. **Counterparty input.** counterparty-check takes an x402 URL; ENS-name input waits for phase 4.

## Uniswap (contracts/src/sepolia/ElfGateHook.sol, ElfCheckout.sol)

1. **Swap cap is fleet-wide, not a gene.** The PRD asks for "the elf's per-epoch swap cap from
   its genome", but genome v1 has no such gene and the genesis genome hashes are already pinned on
   Hedera and in ENS. The hook applies one cap (100 USDC of settlement currency per elf per
   epoch), counted on the USDC side of each swap in `afterSwap`.
2. **Who is "the elf".** v4 hooks see the router, not the person. The hook asks trusted routers
   (ElfCheckout, PositionManager, UniversalRouter 2.1.2) for `msgSender()`, and also checks
   `tx.origin`, so an elf (an EOA) cannot dodge the gate through a router we do not trust. A
   contract wallet acting for an elf through an untrusted router would not be seen; elves are EOAs.
3. **Liquidity manager is the deployer.** There is no SantaVault mirror on Sepolia yet; the
   hook's liquidity manager is Santa's Sepolia treasury (the deployer), changeable by the admin.
4. **Paid in Sepolia USDC.** Genesis genomes' ENSIP-31 preference lists only Hedera USDC
   (eip155:296). ElfCheckout uses the first eip155:11155111 entry if it is USDC or the buyer's own
   token, otherwise pays the elf in Sepolia USDC at the elf's ENS `addr` (its Hedera EVM alias).
5. **Our own pool price.** The fleet pool was started at about 3000 USDC/ETH with about 18.5 USDC
   of liquidity from the deployer; it is a testnet pool, so its price is ours, not a market's.

## Post-quantum (docs/POST_QUANTUM.md)

1. **A seventh gene, `crypto`.** The PRD lists six genes. `crypto` (classical or hybrid) is optional
   and absent from genesis genomes, so their hashes and every past verdict are unchanged. It mutates
   with probability 0.2, drawn after every other gene so no earlier draw moved.
2. **A third prune reason, `QUANTUM_UNSAFE`,** and an optional `quantum` field in EPOCH_VERDICT. Both
   appear only after QuantumCanary trips before an epoch's end.
3. **No births after a trip.** A newborn's ML-DSA key could only be bound to it over classical keys.
   This stays until Santa itself signs with a pre-trip ML-DSA key.
4. **The books, not the money.** Hedera accounts cannot hold post-quantum keys, so funds stay behind
   ECDSA. The PQ layer keeps revenue attribution provable; it does not protect balances.
5. **The premium is HBAR, not fitness.** An attestation costs about four HCS chunks of HBAR from the
   elf's account. Fitness counts USDC only (selection engine 4), so the premium shows in the elf's
   runway rather than in F.
