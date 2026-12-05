# Uniswap developer feedback

Real friction hit while building NaughtyOrNice, with specifics. Updated as we go; phase 5 is the
main Uniswap phase.

## Tooling

1. **Sepolia hardfork vs Foundry (2026-12-05).** Sepolia has run Glamsterdam (Amsterdam EL) since
   2026-10-06, but forge 1.5.1-stable rejects `evm_version = "amsterdam"` ("Unknown evm version").
   We compile for `osaka`. Bytecode is fine; local gas numbers in fork tests may not match the live
   network's Amsterdam repricings. A note in the v4 docs on the recommended Foundry setting for
   Sepolia would help.
2. **HookMiner lives under `test/`.** In `Uniswap/v4-periphery@main` it is at
   `test/shared/HookMiner.sol` (plus `HookMinerCreate3.sol`). Older docs and tutorials import it from
   `src/utils/`, which now 404s. Importing a test file from a dependency is awkward.
3. **No PositionDescriptor listed for Sepolia** in the v4 deployments table, while other chains list one.
