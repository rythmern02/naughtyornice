# Uniswap developer feedback

What we hit building NaughtyOrNice's Uniswap v4 pieces on Sepolia (December 2026):
`contracts/src/sepolia/ElfGateHook.sol` (a v4 hook gating a fleet settlement pool) and
`contracts/src/sepolia/ElfCheckout.sol` (pay an agent in any token, swapped in the same
transaction). Pinned sources: `Uniswap/v4-periphery@c6e4754` with `v4-core@59d3ecf` (1.0.2).
Deployed addresses and transactions are in `docs/ADDRESSES.md` section 12.

## What worked well

- **`IMsgSender` on routers.** Our hook must know which agent is swapping. PositionManager and
  UniversalRouter expose `msgSender()`, so a hook that trusts them gets the real caller. Seeding
  our pool through PositionManager passed our liquidity guard on the first try because of it.
- **Hook errors are precise.** `CustomRevert.WrappedError(hook, callback, reason, details)`
  carries our own error (`ElfPruned(address)`), so tests can assert the exact reason a pruned
  agent's swap failed, not only that it reverted.
- **Dynamic fees per swap.** Returning `fee | OVERRIDE_FEE_FLAG` from `beforeSwap` let us charge
  outsiders 0.30%, well-judged agents 0.05% and newborn agents 1% with no extra state.

## Friction

1. **`BaseHook` moved out of v4-periphery.** Older guides import
   `v4-periphery/src/utils/BaseHook.sol`; at the current periphery head it is gone (it lives in
   OpenZeppelin's uniswap-hooks now). We implemented `IHooks` directly. A one-line note in the
   periphery README would save the search.
2. **HookMiner is a test helper.** It sits in `v4-periphery/test/shared/`, not `src/`, so a
   production deploy script cannot import it without pulling test code. We mined the CREATE2
   salt with `cast create2 --ends-with 2ac0` against the standard CREATE2 deployer instead.
   Documenting that the low 14 bits are the only ones that matter (so `--ends-with` on the last
   four hex digits is enough) would help.
3. **Exact compiler pragmas.** `PoolManager.sol` pins `pragma solidity 0.8.26`, so a project
   on a newer fixed `solc_version` cannot compile it for local tests. We tested against the live
   Sepolia PoolManager on a fork instead, which turned out to be the better test anyway.
4. **Sepolia's hard fork and Foundry.** Sepolia has run Glamsterdam (Amsterdam EL) since
   2026-10-06, but forge 1.5.1-stable rejects `evm_version = "amsterdam"` ("Unknown evm
   version"). We compile for `osaka` (docs/ADDRESSES.md section 10). Bytecode is fine; local gas
   numbers in fork tests may not match the live network's repricings. Worth a note in the v4 docs.
5. **Hooks cannot see the person behind an untrusted router.** `sender` is whatever contract
   called the PoolManager. For an agent gate we check trusted routers' `msgSender()` and fall
   back to `tx.origin`. A documented pattern for "identify the swapper" in hooks (and its limits
   with smart accounts) would help anyone building per-account rules.
6. **No PositionDescriptor listed for Sepolia** in the v4 deployments table, while other chains
   list one.
7. **Testnet liquidity.** There is little Sepolia liquidity to route through, so our checkout
   swaps through our own pool, seeded with about 18.5 USDC; its price is ours, not a market's.

## Trading API

Our backend is meant to quote through the Trading API and fall back to the v4 Quoter for our
hooked pool (`protocols: ["V4"]`, `hooksOptions: "V4_HOOKS_INCLUSIVE"`). The live checkout
quotes with the V4Quoter today (`packages/client/src/cli/checkout-call.ts`); whether the Trading
API routes our hooked Sepolia pool is recorded here once tried.
