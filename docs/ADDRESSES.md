# External addresses, IDs, endpoints and formats

Every external value the code uses lives here with its source and the date it was checked.
**Rule:** nothing goes into code that is not in this file. "On-chain check" means a read-only
call made on the date shown (bytecode size via `cast codesize`, or the stated call). No value was
taken from memory.

Checked: **2026-12-05** unless noted. RPCs used for read-only checks: Hedera testnet
`https://testnet.hashio.io/api` (from Hedera docs, chain ID 296 confirmed via `eth_chainId`);
Sepolia `https://ethereum-sepolia-rpc.publicnode.com` (public RPC, chain ID 11155111 confirmed).

---

## 1. Hedera — HIP-1215 Schedule Service (epoch clock)

| Item | Value | Source | On-chain check |
|---|---|---|---|
| System contract | `0x16b` = `0x000000000000000000000000000000000000016b` | [schedule-service docs](https://docs.hedera.com/evm/hedera-services/system-contracts/schedule-service.md) | `hasScheduleCapacity` answers on testnet ✅ |
| HIP status | **Final**, release **v0.68.0** | [HIP-1215 source](https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-1215.md) | — |
| `scheduleCall(address to, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes callData) returns (int64, address)` | selector `0x6f5bfde8` | HIP-1215, docs | — |
| `scheduleCallWithPayer(address to, address payer, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes callData) returns (int64, address)` | `0xe6599c18` | HIP-1215 | — |
| `executeCallOnPayerSignature(...)` (same params) | `0x105772b2` | HIP-1215 | — |
| `hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) view returns (bool)` | `0xdfb4a999` | HIP-1215 | ✅ returns `true` for +1h at 2M and 15M gas |
| `deleteSchedule(address) returns (int64)` / `deleteSchedule()` redirect | `0x72d42394` / `0xc61dea85` | HIP-1215, docs | — |
| Solidity import | `@hiero-ledger/hiero-contracts/schedule-service/HederaScheduleService.sol`, `.../common/HederaResponseCodes.sol` — npm `@hiero-ledger/hiero-contracts@0.2.0` (latest on npm 2026-12-05) | [HSS tutorial part 1](https://docs.hedera.com/evm/tutorials/hedera/hss-evm/part1-schedule-calls.md) | — |

**Constraints we must respect** (source for each in brackets):

1. Calls never revert. Success = return code `22` (`SUCCESS`) and the schedule address; failure = zero address + a `ResponseCodeEnum` ordinal, e.g. `SCHEDULE_EXPIRY_IS_BUSY`. `SantaEpoch` must check the code itself. [HIP-1215]
2. `expirySecond` must be strictly later than the current consensus second (no same-second self-loop). [HIP-1215 §Security]
3. Max horizon: **measured** — `hasScheduleCapacity` is `true` at now+62 days (5,356,800 s) and `false` at now+63 days. Our 1–6 h epochs are far inside this. [on-chain probe; no doc states the number]
4. Capacity is per second and can be saturated; use `hasScheduleCapacity` and a retry/jitter strategy before `scheduleCall`. [HIP-1215 example `findAvailableSecond`]
5. `scheduleCall` makes the **calling contract the payer**; it must hold enough HBAR to pay gas when the scheduled call executes, or the execution fails. [tutorial part 1]
6. Fees = HAPI `ScheduleSign`-equivalent plus a 20% system-contract markup. [schedule-service docs]
7. `to = address(0)` (contract create) is invalid → `INVALID_CONTRACT_ID`. [HIP-1215 §Open Issues]
8. The precompile does not exist on a local EVM (anvil/forge); the tutorial runs it only against a live network. This is why deployment/kick-off goes through viem or cast, not `forge script`. [tutorial part 1]
9. **Not confirmed by any doc:** "one scheduled call per transaction" (stated in the PRD) and behaviour under `delegatecall`/proxies. We design as if both restrictions hold (one `scheduleCall` per tx; non-proxy contract) and will test on testnet in phase 3.

## 2. Hedera — EVM version

| Item | Value | Source |
|---|---|---|
| Hedera EVM | **Prague**, with EIP-7702 (type-4 tx) disabled and no blobs (EIP-4844/7691/7840) | [Deploying smart contracts](https://docs.hedera.com/evm/development/deploying.md) |
| Foundry profile | `hedera` → `evm_version = "prague"` | `contracts/foundry.toml` |
| `msg.value` / balances | in **tinybars**, not wei | [CCIP page](https://docs.hedera.com/evm/integrations/cross-chain/chainlink-ccip.md) |

## 3. Hedera — USDC and x402

| Item | Value | Source | On-chain check |
|---|---|---|---|
| USDC testnet | `0.0.429274`, 6 decimals, symbol USDC, treasury `0.0.5176` | [Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) | ✅ Mirror Node `/api/v1/tokens/0.0.429274`; EVM facade `0x0000000000000000000000000000000000068cda` returns `decimals()=6`, `symbol()="USDC"` |
| USDC mainnet | `0.0.456858` | Circle (same page) | not checked (no mainnet calls in phase 0) |
| x402 network IDs | `hedera:testnet`, `hedera:mainnet` (CAIP-2), `x402Version: 2`, scheme `exact` | [x402 exact scheme on Hedera](https://docs.hedera.com/solutions/ai/x402/exact-scheme.md) | ✅ in `/supported` below |
| Scheme mechanics | Client sends a partially-signed `TransferTransaction` (base64); facilitator is fee payer and submits; HTS amounts in smallest unit; facilitator checks it is never a net sender and `payTo` gets exactly the amount | same | — |
| Header names | v2 `PAYMENT-SIGNATURE` / `PAYMENT-REQUIRED` / `PAYMENT-RESPONSE`; v1 `X-PAYMENT` / 402 body / `X-PAYMENT-RESPONSE` (deprecated at Blocky402) | [Blocky402 v1→v2 migration](https://blocky402.com/docs/migration-v1-to-v2/) | — |
| npm packages | `@x402/hedera`, `@x402/express`, `@x402/core`, `@x402/fetch` — all **2.33.0** on npm | `npm view` 2026-12-05; names from Blocky402 migration page | — |

**Facilitators listed in Hedera docs** ([facilitators](https://docs.hedera.com/solutions/ai/x402/facilitators.md)) — all open, no API key on testnet; endpoints `GET /supported`, `POST /verify`, `POST /settle`:

| Facilitator | Testnet URL | Testnet fee payer | Mainnet URL | Mainnet fee payer | `/supported` check |
|---|---|---|---|---|---|
| Blocky402 (PRD: first choice) | `https://api.testnet.blocky402.com` | `0.0.7162784` | `https://api.blocky402.com` | `0.0.10571514` | ✅ lists `hedera:testnet`, feePayer `0.0.7162784`, transfer methods `cryptoTransfer`, `transferExecutor` |
| x402.org (testnet only) | `https://x402.org/facilitator` | `0.0.9185802` | — | — | ✅ lists `hedera:testnet`, feePayer `0.0.9185802` |
| Launa | `https://testnet.facilitator.launa.dev` | `0.0.9839454` | per-account `https://<subdomain>.facilitator.launa.dev` (treat as credential) | `0.0.10789914` | ✅ lists `hedera:testnet`, feePayer `0.0.9839454` |

Fallback plan (PRD): self-hosted facilitator. Three independent listed facilitators exist; we will
fail over Blocky402 → x402.org → Launa before self-hosting.

### 3a. Registered x402 suppliers (Hedera testnet)

Found through the Blocky402 discovery listing (`GET https://api.testnet.blocky402.com/discovery/resources`), then terms re-read from each seller's own `402` response (`PAYMENT-REQUIRED`, x402 v2) on 2026-12-05. Allowlist file: `fleet/suppliers.json`.

| id | URL | payTo | asset | amount (atomic) | fee payer advertised |
|---|---|---|---|---|---|
| vouch-price | `GET https://usevouch.fly.dev/v1/price?pair=HBAR-USDC` | 0.0.11726403 | 0.0.429274 (USDC) | 3000 | 0.0.7162784 (Blocky402) |
| rhizo-inference | `POST https://api.rhizo.reza.dev/v1/chat/completions` (OpenAI-compatible, `max_tokens` accepted) | 0.0.11716689 | 0.0.429274 (USDC) | 3000 (also offers HBAR, ~6983644 tinybar) | 0.0.7162784 (Blocky402) |

Note: vouch's price was 3200 in the discovery listing and 3000 in its live 402 on 2026-12-05. The policy cap is the live figure; a price rise is refused until a human re-reviews.

## 4. ERC-8004 (agent identity / reputation)

| Item | Value | Source | On-chain check |
|---|---|---|---|
| IdentityRegistry — Hedera testnet | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | [erc-8004-contracts README](https://github.com/erc-8004/erc-8004-contracts) §Hedera Testnet | ✅ code present (130-byte ERC-1967 proxy; impl `0x7274e874ca62410a93bd8bf61c69d8045e399c02`; owner `0x547289319C3e6aedB179C0b8e8aF0B5ACd062603`) |
| ReputationRegistry — Hedera testnet | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | same | ✅ code present |
| IdentityRegistry — Sepolia | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | same, §Ethereum Sepolia | ✅ code present |
| ReputationRegistry — Sepolia | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | same | ✅ code present |
| ValidationRegistry | **not deployed / not listed** on any chain | same | — |
| Spec status | ERC-8004 **Draft** | [EIP-8004](https://eips.ethereum.org/EIPS/eip-8004) | — |

Interfaces we use (from EIP-8004): `register(string agentURI, MetadataEntry[] metadata) returns (uint256 agentId)`
(+ `register(string)`, `register()`), `setAgentURI(uint256,string)`, `setMetadata(uint256,string,bytes)`,
`setAgentWallet(uint256,address,uint256 deadline,bytes signature)`,
`giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)`
— **the submitter must not be the agent's owner or approved operator**, so feedback must come from a
Santa-side account that does not own the elf's identity NFT. Registration file `type` =
`https://eips.ethereum.org/EIPS/eip-8004#registration-v1`; `registrations[].agentRegistry` =
`{namespace}:{chainId}:{identityRegistry}`.

Note: these registries are upgradeable proxies owned by a third party. Our "no proxies" rule
covers our contracts; we record this dependency risk in DISCLOSURE.md.

## 5. HCS-14 (Universal Agent ID)

| Item | Value | Source |
|---|---|---|
| Status | Draft | [HCS-14](https://hol.org/docs/standards/hcs-14) |
| UAID formats | `uaid:aid:{base58(sha384(canonical JSON))};uid=…;registry=…;nativeId=…` and `uaid:did:{id};uid=…;proto=…;nativeId=…` | same |
| Required canonical fields | `registry, name, version, protocol, nativeId, skills` (keys sorted; skills sorted ascending; SHA-384; Base58) | same |
| nativeId example | `hedera:testnet:0.0.123456` | same |
| SDK | `@hashgraphonline/standards-sdk` **0.1.192** on npm — the HCS-14 page does **not** name it; to be checked against the SDK's own docs before use in phase 3 | `npm view` |

## 6. ENSv2 (Sepolia) and Enhanced Access Control

Source for all addresses: [ENS deployments, Sepolia (ENSv2)](https://docs.ens.domains/learn/deployments#sepolia-ensv2); contract source pinned at [contracts-v2@5026725](https://github.com/ensdomains/contracts-v2/tree/5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb) (ABIs in `contracts/deployments/sepolia/`).

| Contract | Sepolia address | On-chain check |
|---|---|---|
| RootRegistry | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` | ✅ code |
| ETHRegistry (PermissionedRegistry) | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` | ✅ code |
| ETHRegistrar | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` | ✅ code |
| VerifiableFactory (also UserRegistryFactory on Sepolia) | `0xda70306c98e97ece36f997a21368e53298572991` | ✅ code |
| UserRegistryImpl (subregistry implementation) | `0x0822d199699f0a9d378617817a1439663234a126` | ✅ code |
| PermissionedResolverImpl | `0x115eb53f0c60696633855f90b138178fb40b2b2c` | ✅ code |
| UniversalResolver (canonical proxy, same on mainnet) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | ✅ code |
| UniversalResolverV2 | `0x24e1d8e068620b647ca097f961a61055f4f42d72` | not checked |
| MockUSDC (registration payment on Sepolia; `mint` is open) | `0x240b0316df57887dbbe58b586508b19e633a14aa` | ✅ code |
| PublicResolverV2 (resolver for the parent name) | `0xdc4a563d00f5c3012b699794eb9e13a561be386f` | ✅ code (2026-12-05) |
| StandardRentPriceOracle (`ETHRegistrar.rentPriceOracle()`) | `0x8196665d4ca7488b6474a9ec8e7d2719fb42263a` | from deployments json |

Read-only checks 2026-12-05: `isAvailable("naughtyornice")` = true; 1-year `getRegisterPrice` with MockUSDC = 8000021 (8.000021 MockUSDC), premium 0; `MIN_COMMITMENT_AGE` 60 s, `MAX_COMMITMENT_AGE` 86400 s, `MIN_REGISTER_DURATION` 2419200 s. Registration script: `scripts/ens-register-sepolia.sh`.

The full table (BatchRegistrar, PublicResolverV2, reverse registrars, DNS resolvers, etc.) is on
the source page; we add rows here only when code uses them.

**How we will use it** ([permissioned-registry](https://docs.ens.domains/ensv2/permissioned-registry), [permissioned-resolver](https://docs.ens.domains/ensv2/permissioned-resolver), [verifiable-factory](https://docs.ens.domains/ensv2/verifiable-factory), [EAC](https://docs.ens.domains/ensv2/enhanced-access-control), [eth-registrar](https://docs.ens.domains/ensv2/eth-registrar)):

- `.eth` registration: commit–reveal on ETHRegistrar (`makeCommitment(label, owner, secret, subregistry, resolver, duration, referrer)` → `commit` → wait ≥ 60 s → `register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)`), paid in ERC-20 (MockUSDC on Sepolia).
- Subnames: deploy a `UserRegistryImpl` proxy via `VerifiableFactory.deployProxy(impl, salt, initialize(grants))`, point the parent at it with `setSubregistry`, then `register(label, owner, registry, resolver, roleBitmap, expiry)` on it; `unregister` needs `ROLE_UNREGISTER`.
- EAC: `grantRoles/revokeRoles(resource, roleBitmap, account)`, `grantRootRoles/revokeRootRoles`, `hasRoles`, `roles`; bitmap = 32 regular roles (one nybble each, bits 0–127) + admin mirror at `role << 128`; ≤ 15 holders per role; event `EACRolesChanged`.
- Registry roles: `ROLE_REGISTRAR 1<<0`, `ROLE_REGISTER_RESERVED 1<<4`, `ROLE_SET_PARENT 1<<8`, `ROLE_UNREGISTER 1<<12`, `ROLE_RENEW 1<<16`, `ROLE_SET_SUBREGISTRY 1<<20`, `ROLE_SET_RESOLVER 1<<24`, `ROLE_CAN_TRANSFER_ADMIN (1<<28)<<128`, `ROLE_SET_URI 1<<36`, `ROLE_UPGRADE 1<<124`.
- Resolver roles: `ROLE_SET_ADDRESS 1<<0`, `ROLE_SET_TEXT 1<<4`, `ROLE_SET_CONTENTHASH 1<<8`, `ROLE_SET_ABI 1<<12`, `ROLE_SET_INTERFACE 1<<16`, `ROLE_SET_NAME 1<<20`, `ROLE_SET_DATA 1<<24`, `ROLE_LINK 1<<28`, `ROLE_CAN_NAME 1<<120`, `ROLE_UPGRADE 1<<124`. Argument-scoped grants via `grantSetterRoles(setter, account)`; resource = `keccak256(bytes(key))` for text/data keys. `grantRoles` on the resolver always reverts (`EACCannotGrantRoles`).
- ⚠ **Design-critical finding:** PermissionedResolver roles are scoped **per resolver instance, not per name** ("There is no per-name scoping"). A text-key grant on a shared resolver would let elf A write elf B's records. ⇒ **Each elf gets its own PermissionedResolver proxy** (salt `keccak256(abi.encode(keccak256("OwnedResolver"), owner, version))`), with `SantaRegistrar` as admin and the elf granted only `ROLE_SET_TEXT`/`ROLE_SET_DATA` scoped to its own keys (`agent-context`, `agent-endpoint[...]`, `payment-preference`, `accounts[...]`). `setText(name, key, value)` takes a **DNS-encoded name**; reads go through `resolve(name, data)`.
- Mainnet: the deployments page says ENSv2 is live and default on mainnet (RootRegistry `0x2553c09be6447beffdb86fa622ad41fb8f77a91e`, ETHRegistrar `0xd6d8369e55c94ae8afa714e6cf7ab5be54d5cc81`), but the [Aug 12 2026 beta blog](https://ens.domains/blog/post/ensv2-beta-public-testing) says mainnet timing would follow testing. Not checked on-chain (no mainnet calls in phase 0). **Question for you, see §11.**

## 7. ENSIP record keys (all four are **Draft**; [index](https://docs.ens.domains/ensip/))

| ENSIP | Key(s) | Value | Source |
|---|---|---|---|
| 25 — AI Agent Registry ENS Name Verification | `agent-registration[<registry>][<agentId>]` — `<registry>` = ERC-7930 address (hex, `0x`), `<agentId>` without `[` `]` | non-empty string, SHOULD be `"1"` | [ENSIP-25](https://docs.ens.domains/ensip/25) |
| 26 — Agent Text Records | `agent-context` (text); `agent-endpoint[<protocol>]`, protocol ∈ `mcp`, `a2a`, `web` (others MAY) | context: any format (we use JSON); endpoint: a valid URL | [ENSIP-26](https://docs.ens.domains/ensip/26) |
| 28 — ENS Name Owned Accounts | ENSIP-24 data records: `accounts[<chainId>]` = `abi.encode(address...)`; `accounts[<chainId>][<0x lowercase account>]` = `abi.encode(uint256 expiresAt, bytes signature)`; optional `accounts-chains` | EIP-712 `Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)`, domain `{name:"ENS Name Owned Accounts", version:"1", chainId}` (no verifyingContract); ECDSA or ERC-1271; expiry ≤ 2 years; **owned accounts are not payment addresses** | [ENSIP-28](https://docs.ens.domains/ensip/28) |
| 31 — Payment Preferences | ENSIP-24 data record `payment-preference` | concatenated ERC-7930 v1 addresses; zero-length address = chain native asset; malformed entry voids the record | [ENSIP-31](https://docs.ens.domains/ensip/31) |

ERC-7930 layout (verified by our tests against the ENSIP-25 and ENSIP-31 worked examples, `packages/shared/test/erc7930.test.ts`):
`0001` version · `0000` chain type eip155 · 1-byte chain-ref length · big-endian chain id · 1-byte address length (20 or 0) · address.
Hedera USDC as ENSIP-31 entry = eip155 chain 296 + long-zero address `0x…068cda` (our encoding choice; ERC-7930 has no Hedera-native form we could confirm).

ENSIP-28 domain separator on Sepolia (from the ENSIP): `0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6`; Consent typehash `0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d`.

**ENSIP-28 + Hedera:** the consent is EIP-712 over an EVM `address` with `accountChainId`. An elf's Hedera ECDSA account has an EVM alias, so we list it under chain `296`. Hedera account IDs (`0.0.N`) cannot be expressed directly.

## 8. Uniswap v4 (Sepolia) and Trading API

Source: [v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments.md) §Sepolia: 11155111 (cross-checked against `deployments.json`, generated 2026-11-09).

| Contract | Sepolia address | On-chain check |
|---|---|---|
| PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` | ✅ code |
| PositionManager | `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4` | ✅ code |
| V4Quoter | `0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244` | ✅ code |
| StateView | `0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C` | ✅ code |
| UniversalRouter (Trading API uses 2.1.2) | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` (also listed: `0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b`, 2.1.1 `0x7dfd4f31be6814d2906bde155c3e1b146eac1468`) | ✅ code (2.1.2 and `0x3A9D…`) |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | ✅ code |
| PositionDescriptor | **not listed for Sepolia** | — |
| HookMiner | `test/shared/HookMiner.sol` (and `HookMinerCreate3.sol`) in `Uniswap/v4-periphery@main` — a **test** helper, not under `src/` | `gh api` repo tree, 2026-12-05 |

| Trading API item | Value | Source |
|---|---|---|
| Base URL | `https://trade-api.gateway.uniswap.org/v1` (`POST /quote`, `POST /swap`; OpenAPI at `/v1/api.json`) | [quote reference](https://developers.uniswap.org/docs/api-reference/aggregator_quote.md), [integration guide](https://developers.uniswap.org/docs/trading/swapping-api/start-building/integration-guide.md) |
| Auth | header `x-api-key`; also `Content-Type: application/json`, `Accept: application/json` (wrong values → 401) | integration guide, [FAQ](https://developers.uniswap.org/docs/trading/swapping-api/faqs) |
| Rate limit | 6 req/s per key by default | FAQ |
| Keys | free, from [developers.uniswap.org/dashboard](https://developers.uniswap.org/dashboard); backend only | integration guide |
| Sepolia | listed as supported testnet (11155111, UR 2.1.2); "all listed testnets are accessible via the API" | [supported chains](https://developers.uniswap.org/docs/trading/swapping-api/supported-chains) |
| Hooked pools | `protocols: ["V4"]` + `hooksOptions: "V4_HOOKS_INCLUSIVE" | "V4_HOOKS_ONLY" | "V4_NO_HOOKS"`; with `protocols` set, `routingPreference` must be `BEST_PRICE`. Whether it routes *our* hooked Sepolia pool is unknown until tried (PRD already plans V4Quoter fallback) | quote reference |
| Attribution | `X-Agent-Info: {"decision_origin":"autonomous","integration_name":"…","version":"…"}` (≤ 1024 bytes; no PII) | [agent attribution](https://developers.uniswap.org/docs/trading/swapping-api/start-building/agent-attribution.md) |

## 9. Chainlink CCIP — Hedera testnet ↔ Sepolia

**The lane exists, both directions — verified on-chain**, not only in docs.

| Item | Hedera testnet | Ethereum Sepolia | Source |
|---|---|---|---|
| Chain selector | `222782988166878823` | `16015286601757825753` | [Hedera CCIP page](https://docs.hedera.com/evm/integrations/cross-chain/chainlink-ccip.md) |
| Router | `0x802C5F84eAD128Ff36fD6a3f8a418e339f467Ce4` ✅ code | `0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59` ✅ code | same |
| Lane check | `router.isChainSupported(16015286601757825753)` → **true**; `getOnRamp(...)` → `0x023B31f937cFb8ce59A264C73D3D4CB345Fb3Aef` | `router.isChainSupported(222782988166878823)` → **true** | on-chain, 2026-12-05 |
| LINK | `0x90a386d59b9A6a4795a011e8f032Fc21ED6FEFb6` | `0x779877A7B0D9E8603169DdbD7836e478b4624789` | Hedera CCIP page |
| Fee token (wrapped native) | WHBAR `0xb1F616b8134F602c3Bb465fB5b5e6565cCAd37Ed` (8 decimals) | — | same |
| RMN proxy / TokenAdminRegistry | `0x0Df355104424BABfb2404600A4258CfE140a78Cf` / `0xA6643e4f53ceABad16970e8592D4eF7fea49260a` | — | same |

Caveats: fees on Hedera in LINK or WHBAR (not native HBAR); delivery "can take several minutes";
the Chainlink CCIP Directory (the stated source of truth for rate limits and destination gas
limits) returned 404 for both chain pages today, so per-lane rate limits and max destination gas
are **unknown** — to be read from the router/OffRamp on-chain in phase 4. Hedera's CCIP demos are
"not audited".

## 10. Ethereum Sepolia — hard fork and Foundry

| Item | Value | Source |
|---|---|---|
| Live fork | **Glamsterdam** (Amsterdam EL + Gloas CL), active on Sepolia since **2026-10-06 13:53:36 UTC** (epoch 353,024) | [EF blog 2026-12-01](https://blog.ethereum.org/2026/12/01/glamsterdam-hoodi-reschedule), [ethereum.org/roadmap/glamsterdam](https://ethereum.org/roadmap/glamsterdam/) |
| Foundry | updated to **forge 1.5.1-stable** (foundryup, 2026-12-05). `--evm-version amsterdam` → *"Unknown evm version: amsterdam"* (also on 1.4.4). `osaka` works | local run |
| solc | pinned `0.8.30` (forge default here; npm latest `solc` is 0.8.39) | `contracts/foundry.toml` |
| Our setting | `sepolia` profile compiles for **`osaka`** — the newest fork our toolchain knows. Bytecode for an older fork runs on a newer one; what we lose is local gas accuracy for Amsterdam repricings in fork tests. **Logged as a deviation and a FEEDBACK.md item.** | — |

## 11. Hackathon logistics — NOT CONFIRMED

`ethglobal.com/events` returned 403 to our fetcher. Submission deadline, partner-prize selection
limit, video length rule and exact prize names are **unconfirmed** — see questions in the phase 0 report.

## 12. HCS topics and our own deployments

Created 2026-12-05.

### Hedera testnet

| What | ID | Created in | Link |
|---|---|---|---|
| Elf `tinsel` account (ECDSA) | `0.0.11746790` / `0xb305d565e08f2d6499584502dd7566050ae52032` | faucet auto-create; USDC associated in `0.0.11746790@1796480281.648617355` | [HashScan](https://hashscan.io/testnet/account/0.0.11746790) |
| Self-hosted facilitator fee payer (ECDSA) | `0.0.11746797` / `0xdc9fcce11f23af8187397acf65df57a2ab8dbee5` | faucet auto-create; finalised in `0.0.11746797@1796480280.974981182` | [HashScan](https://hashscan.io/testnet/account/0.0.11746797) |
| `non.ledger` topic (no admin key, no submit key) | `0.0.11746835` | `0.0.11746790@1796480282.067706790` | [HashScan](https://hashscan.io/testnet/topic/0.0.11746835) |
| `non.decisions.tinsel` topic (no admin key; submit key = tinsel's key) | `0.0.11747471` | `0.0.11746790@1796483227.348448167` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747471) |
| Elf `holly` account (ECDSA) | `0.0.11747586` / `0x211ec27f8b88d404fc2ad478430f24f82c60e6f9` | `0.0.11746797@1796483913.132480616` (created by the fee payer) | [HashScan](https://hashscan.io/testnet/account/0.0.11747586) |
| `non.decisions.holly` topic (no admin key; submit key = holly's key) | `0.0.11747588` | `0.0.11747586@1796483920.006151867` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747588) |
| Elf `jingle` account (ECDSA) | `0.0.11747589` / `0x198e02adb34b0d1ef579f83d35c948f9bce56de8` | `0.0.11746797@1796483924.891787386` (created by the fee payer) | [HashScan](https://hashscan.io/testnet/account/0.0.11747589) |
| `non.decisions.jingle` topic (no admin key; submit key = jingle's key) | `0.0.11747591` | `0.0.11747589@1796483931.928143707` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747591) |
| Elf `mistle` account (ECDSA) | `0.0.11747595` / `0x6c85fb41872033313657c8fe3f1743f7a943a3b4` | `0.0.11746797@1796483935.311777935` (created by the fee payer) | [HashScan](https://hashscan.io/testnet/account/0.0.11747595) |
| `non.decisions.mistle` topic (no admin key; submit key = mistle's key) | `0.0.11747601` | `0.0.11747595@1796483943.712302483` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747601) |
| Elf `pepper` account (ECDSA) | `0.0.11747602` / `0xdc05e9332091c9a8282905a94249d201aabbf6f4` | `0.0.11746797@1796483947.507842503` (created by the fee payer) | [HashScan](https://hashscan.io/testnet/account/0.0.11747602) |
| `non.decisions.pepper` topic (no admin key; submit key = pepper's key) | `0.0.11747604` | `0.0.11747602@1796483954.558878855` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747604) |
| Elf `snowdrop` account (ECDSA) | `0.0.11747606` / `0x86f402ed8e6d2bdf3310b739f9b0d8e4a50d847b` | `0.0.11746797@1796483958.292997414` (created by the fee payer) | [HashScan](https://hashscan.io/testnet/account/0.0.11747606) |
| `non.decisions.snowdrop` topic (no admin key; submit key = snowdrop's key) | `0.0.11747610` | `0.0.11747606@1796483964.045122162` | [HashScan](https://hashscan.io/testnet/topic/0.0.11747610) |
| `non.santa` topic (no admin key; submit key = Santa operator) | `0.0.11748740` | `0.0.11748637@1796489398.014995354` | [HashScan](https://hashscan.io/testnet/topic/0.0.11748740) |
| Santa operator (ECDSA) | `0.0.11748637` / `0x3fcb75dec3c76f44c945a54c48bf2a43f71bff4c` | `0.0.11746797@1796488772.003794883` (created by the fee payer, 20 HBAR) | [HashScan](https://hashscan.io/testnet/account/0.0.11748637) |
| `SantaEpoch` **test clock v1, retired** (no withdraw; ~9.95 HBAR stranded; 600 s epochs, 120 s window, genesis 1796488200) | `0xCC7bB371a017f49eC2f712924a16381041b827E2` | deploy `0x2c51c8923c5f961a1396f61df1b98bfa1e6f1726839463a8c510baddff9e4d8d`; funded 10 HBAR `0x4ea0e815…448b0`; `open()` `0x4a466b99ca85456607962cf2b0fbc59307bd20a625669df24f000eb682a4e29c` | [HashScan](https://hashscan.io/testnet/contract/0xCC7bB371a017f49eC2f712924a16381041b827E2) |
| First HIP-1215 schedule (close of epoch 1 at 1796489400; **reverted `TooEarly`**, see DEVIATIONS) | `0.0.11748649` / `0x0000000000000000000000000000000000b34529` | created by `open()` | [HashScan](https://hashscan.io/testnet/schedule/0.0.11748649) |
| `SantaEpoch` **test clock v2** (`CLOSE_DELAY` 5 s, `withdrawGas`; 600 s epochs, 120 s window, genesis 1796489400) | `0.0.11748827` / `0x8A6BeBbe6086FeF6dAF99Fd94353814959ec79a9` | deploy `0x8bb2f260942725c83e071e752cd22ab80d7646807d4b1bbd4f84d7d4807fdcdb`; funded 10 HBAR `0x94fe73a776e1024c5324cf9b56f00f098ed36df42103a11e74d403f36f24262b`; `open()` `0x0b280e6c218e1099b9f22129edd0e15d8a0974e88c14da9ded01263cd7c6cdcd` (2026-12-05) | [HashScan](https://hashscan.io/testnet/contract/0x8A6BeBbe6086FeF6dAF99Fd94353814959ec79a9) |
| v2 first schedule (close of epoch 0 at 1796490005) | `0.0.11748832` / `0x0000000000000000000000000000000000B345E0` | created by v2 `open()` | [HashScan](https://hashscan.io/testnet/schedule/0.0.11748832) |
| v2 keeper-less test: **passed** (closes of epochs 0 and 1 ran as scheduled calls, `SUCCESS`); unused 4.40 HBAR withdrawn | evidence `evidence/phase3-clock-keeperless-2026-12-05.json` | — | — |
| **`SantaEpoch` production clock** (genesis 1796479722 = elves' clock, 21600 s epochs, 600 s challenge window, bond 1 HBAR = 1e8 tinybar, close gas 1.8M; admin+operator = Santa operator) | `0.0.11749051` / `0xAC7CDc545c5622e07FcBbe743CeDB81279286Fc3` | deploy `0x7ed8d64a6e56f709314af073df776c3ff5f4418a24f5d368417a0a88029e5efd`; funded 20 HBAR `0x32857f1a81b91f90c2f1ad06f3601fd7db80567600ed3b13be7121b7ddd61879`; `open()` `0x27048dc2d83c22abe58ea9ea74b6900b90ca8a83092c644698e41c66924739c4` (2026-12-05) | [HashScan](https://hashscan.io/testnet/contract/0xAC7CDc545c5622e07FcBbe743CeDB81279286Fc3) |
| Production first schedule (close of epoch 0 at 1796501327) | `0.0.11749055` / `0x0000000000000000000000000000000000b346bF` | created by production `open()` | [HashScan](https://hashscan.io/testnet/schedule/0.0.11749055) |
| **`ElfRegistry`** (epochs = production clock, admin = Santa operator; not sealed) | `0.0.11749066` / `0xE7A010589EDF7fb1E69afA6C2822B821475c725f` | deploy `0xd9815a701c21c24d55b9f08360dbfd2433b21eec5dbbee399a479b3def947d9e` (gas paid by fee payer `0.0.11746797`); `setVault` `0x619b932e6d05c18de02774b69e4fa31931f0b562b68e23fb01255fb878658b92` | [HashScan](https://hashscan.io/testnet/contract/0xE7A010589EDF7fb1E69afA6C2822B821475c725f) |
| **`SantaVault`** (token USDC `0.0.429274`, admin = Santa operator) | `0.0.11749070` / `0x6959b5BF4bFCd5Bf58775e326825D2e05B136522` | deploy `0xd1cefc6a7e0c39623c880f577cf3319f732d4f67f35401f1b21f32a4f3ba9695` (gas paid by fee payer); HIP-719 `associate()` `0x82fa873435b8fdab3d5b4b0551d4bf147ed0af20b896d475c68462167a9edc17` (Mirror shows USDC associated, balance 0) | [HashScan](https://hashscan.io/testnet/contract/0x6959b5BF4bFCd5Bf58775e326825D2e05B136522) |
| **`VerdictBridge`** (CCIP sender; epochs = production clock, dest = Sepolia `VerdictReceiver`, fee token LINK `0x90a386d59b9A6a4795a011e8f032Fc21ED6FEFb6`, dest gas 300k; admin = Santa operator) | `0.0.11750621` / `0x700458797F2232034F3A3Bd906F5bE4fcc8cCbca` | deploy `0x77411f26bd4a6e1a8734bf2fcd8a2610d243778315e289967dfc890e06bfe57c`; `configure` `0x33e3f1dba736b3dedb3db19e0feeae1d8f998c0a5cb96483d770273330cf4d40`; quoted fee 0.081 LINK per verdict (2026-12-06) | [HashScan](https://hashscan.io/testnet/contract/0x700458797F2232034F3A3Bd906F5bE4fcc8cCbca) |

**`QuantumCanary`** (docs/POST_QUANTUM.md; deployed 2026-12-06 by the fee payer `0.0.11746797`, no admin, no bounty yet): `0.0.11757971` / `0x9Bab641eBAE0D7c18910b289Ad28Af4a2Ba87E17`, deploy tx [`0xdee77852…`](https://hashscan.io/testnet/transaction/0xdee77852a1dd338aae3d3667e90ddffc33532163eb5b2256f779062c449763d6). Constructor `(counter 0, y 0x9b6e…dfd1)`: x = sha256("NaughtyOrNice quantum canary v1" ‖ uint32 0) = `0x05c0…ca02`, checked on secp256k1 on-chain; canary key address `0xD35a380C15Cf22FCf781668cC5CaE5eD022f2565`. `trippedAt()` = 0 at deploy (read through Mirror Node `contracts/call`).

**ERC-8004 Identity Registry** (not ours; source: github.com/erc-8004/erc-8004-contracts README, "Hedera Testnet", and `abis/IdentityRegistry.json`, read 2026-12-06; bytecode present at the address, an ERC-1967 proxy): `0x8004A818BFB912233c491871b3d84c89A494BD9e` on Hedera testnet (chain 296; `eth_chainId` = `0x128`). The same address is listed for Ethereum Sepolia. Hedera mainnet's chain id is 295 (`eth_chainId` on mainnet.hashio.io = `0x127`, 2026-12-06).

Elf identities: each elf called `register(agentURI)` from its own key, 2026-12-06. `agentWallet` = the elf's own address.

| Elf | agentId | agentURI | tx |
|---|---|---|---|
| tinsel | 505 | `<fleet>/elves/tinsel/registration.json` | `0xce0c8feeb6d8ef0ef8de817a7fec46d55cc744c2bc967b53196f178e4d0ed99e` |
| jingle | 507 | `<fleet>/elves/jingle/registration.json` | `0x06a91977e3e49abd028f1ed58f4441b83a911da82f389b3f4b927ebcb8b36a82` |
| mistle | 508 | `<fleet>/elves/mistle/registration.json` | `0x60c6567d2cddb6d9db116d628c52b3e0665ed7dc7cf6d652d9c2de9cce9aae48` |
| pepper | 509 | `<fleet>/elves/pepper/registration.json` | `0x4c918c43d1b4f3b77d74ba6c2e4b40cb632d4d260778aec0d65d27af7d224d43` |
| holly | 511 | `<fleet>/elves/holly/registration.json` | `0x44d04256c20cbaf067773ae62319f9c78d8d60102223e0e74e8ca80e2a451cda` |
| snowdrop | 512 | `<fleet>/elves/snowdrop/registration.json` | `0x72fcb6e5e9fd92b16a791fad4abe608999687c48304f7e4608e0c07b18e67258` |

Note: agentId 506 is a duplicate mint by tinsel (same URI), made when the first run failed on holly after tinsel's mint and the retry minted again (tx `0x0b90c5f9402f962be760ab13355573e531fbf08747db285f7198640613e3d1e6`). The registration file lists 505 only, so 506 does not verify. ERC-8004 has no burn; it is left as is. holly and snowdrop registered later the same day, after the team sent each 10 testnet HBAR from the faucet (they had 0.05 and 0.27, under the ~0.39 HBAR `register` costs).

Genesis registrations on `ElfRegistry` (`registerGenesis(namehash, evm, genomeHash, seedCap=0)`, 2026-12-05):

| Elf | id (namehash) | account | genomeHash | tx |
|---|---|---|---|---|
| tinsel.elves.naughtyornice.eth | `0x15353fa1006cacf6fb8154880a8cdb194cfffea19d682cf85c26f1d27ce2cb75` | `0.0.11746790` / `0xb305d565e08f2d6499584502dd7566050ae52032` | `0x52231ef1db04f7a5fcb548bd05b653b8bf21427b5e7e69bd688bdc8c65a8fb45` | `0x21cab7a7663d0e753a3d2b2d60867ac9df87f5e0b638c3c791893b9b0ae7f055` |
| holly.elves.naughtyornice.eth | `0xc2d2853fe854fe8a07b5b35543d9d034a6fbb2887f852bae9264c10dc3599b07` | `0.0.11747586` / `0x211ec27f8b88d404fc2ad478430f24f82c60e6f9` | `0xf97515db26e3c39ba4d09c99d6a24656cd4dde7f835b79807bfcbc31e0d90241` | `0x1728530697c3c2c0ad8f0c30d9ff28ab532f3f867643ad5434305fd68338783b` |
| jingle.elves.naughtyornice.eth | `0xf71910b9137249338d2dd5acaad0f52a20a32a72295148759a64bb959f0393c1` | `0.0.11747589` / `0x198e02adb34b0d1ef579f83d35c948f9bce56de8` | `0x17011d04f713fc03c4edc6b247d763161b7b87e7d1f83f783ff5df2bd76b4011` | `0x0f4e913340d701c03c6328b5af920daafe00561aad49cc42410395026061fd1e` |
| mistle.elves.naughtyornice.eth | `0xf667cc4947a4e06cb3a0132faa33b388913e821c15d6cc8dcc28bf4d4a22bfe4` | `0.0.11747595` / `0x6c85fb41872033313657c8fe3f1743f7a943a3b4` | `0x7a44586f6261cd527e80188a38e132ece6d0530d4da30d6aa49932305fbcde0b` | `0x623e38775d798b253346c4fbe6503eec86ae9232cf98f5a932f92d84d7340a6a` |
| pepper.elves.naughtyornice.eth | `0x1bef2cce3bb4329c4f885245589e2dbaf2f0b2d8a63e00bf249e3fbd9b4ec078` | `0.0.11747602` / `0xdc05e9332091c9a8282905a94249d201aabbf6f4` | `0x17cb4f7173cc74f95c56133fc67441de87929630fa62fd589a2979c9dad5232c` | `0x2c749787132995074b23b23c49f08cc3603e63be8428b269b0596a14bcef8f3a` |
| snowdrop.elves.naughtyornice.eth | `0x1dc295f397f61a356e765fd4f2a9654d57d8af332be7b85857c04c789623a2f5` | `0.0.11747606` / `0x86f402ed8e6d2bdf3310b739f9b0d8e4a50d847b` | `0x10d4342cd62dcac20465cb50b7855735323d9d37c9373b7b8eec5bc9878e3cc1` | `0xc5d6aef63ef24049c46131c8ef161ef12d29b700fe92e4b4f4cfcad4c2ed25d8` |

### Ethereum Sepolia (ENSv2)

| What | Value | Tx |
|---|---|---|
| Deployer / name owner | `0x0CDb68D74136Da89953B7fEb7dDd5856FdFB0B8E` | — |
| `naughtyornice.eth` registered, 1 year, resolver PublicResolverV2 (subregistry set 2026-12-06, below) | — | commit [`0x2b780494…`](https://sepolia.etherscan.io/tx/0x2b78049410fca280e144f89363c77f399aaabca91e519bf595b04a17bddc7dd7), register [`0x214832d8…`](https://sepolia.etherscan.io/tx/0x214832d80f3bcce59becbc23eadb2dcf43197303a04bba59772cf7acb570e5d2) |
| `naughtyornice.eth` root registry (UserRegistry proxy; owner = deployer) | `0x925dC7ee0e6Bb069eA91D8C995b74765b3190cDD` | deployProxy [`0x6bf0599a…`](https://sepolia.etherscan.io/tx/0x6bf0599a420bf9724a98610ba3d73857bde31ae77a20afe17d772e001fb049db); ETHRegistry `setSubregistry` [`0x36671f28…`](https://sepolia.etherscan.io/tx/0x36671f285c6b0e343ab0f384da192981f6faf669b49d2da82dde6e7d91f504f5) |
| **`SantaRegistrar`** (admin + operator = deployer; not sealed) | `0x7555D9545A9B203Feef2FdDA8Ff835c080396C5D` | [Etherscan](https://sepolia.etherscan.io/address/0x7555D9545A9B203Feef2FdDA8Ff835c080396C5D) (created by `forge create`, 2026-12-06) |
| `elves.naughtyornice.eth` registry (UserRegistry proxy, roles: SantaRegistrar only, no upgrade role) | `0x2c67588dBF5061578388e5593421d04617A91A7c` | registered in root [`0x028bd6eb…`](https://sepolia.etherscan.io/tx/0x028bd6eb4ff301fd447c6ebd87a0cf7702d54d7b38ed83a67ad5f5e7902e7faa); parents set [`0xcb0e9486…`](https://sepolia.etherscan.io/tx/0xcb0e94865412c3ce9ad8305792a7573ef0a503a29f4a5f18ae6de4bca27e8eb2) |
| `graveyard.naughtyornice.eth` registry | `0x146528e2E97E5AeF01A0A6300116e34F90D79F46` | registered in root [`0xbe29a665…`](https://sepolia.etherscan.io/tx/0xbe29a665e58c1c37cd77b275aadadf528e928b3922c46b6870c436ac9804e127) |
| **`VerdictReceiver`** (CCIP; source = Hedera testnet selector 222782988166878823, sender = `VerdictBridge`) | `0xcad65FEebC4C2a4E1aC31a2AF76eF3fC24FE8C50` | `setVerdictSource` [`0x2c40b8dc…`](https://sepolia.etherscan.io/tx/0x2c40b8dce77f9fc913f56dc9d3967628d1b2c65261839dc3a94e5b58c0d2e3be); `setSourceSender` [`0x6729c90e…`](https://sepolia.etherscan.io/tx/0x6729c90ebf7e53005a2d5c170abcf9688ea88eaf7364512dd58e1e3bf52c0e3b) |

Genesis elves on Sepolia (`registerGenesis`, 2026-12-06). Each has its own PermissionedResolver; `addr` = the elf's Hedera EVM alias. Each elf was sent 0.003 Sepolia ETH and wrote its own ENSIP-26/28/31 records (`pnpm -F @non/elf ens-publish`).

| Elf | Resolver | registerGenesis |
|---|---|---|
| tinsel | `0xE6e4d1A13bba0B2675E653193b0CdA36C499B519` | [`0x908e6ee7…`](https://sepolia.etherscan.io/tx/0x908e6ee7d0def0fb2bba0ba89f36c8907b6744cca811ab6b5dee4d73e723cf87) |
| holly | `0x2d7208Ba68AdB7C8dDD0c8854376D7bC26B9b4e8` | [`0x61837108…`](https://sepolia.etherscan.io/tx/0x61837108781076efba24494d8c7b561b9ccced84427d7c874144288d20025671) |
| jingle | `0x0EddE431Fe3bA193C64a4c03B3E57E809F3c9501` | [`0x6d07f993…`](https://sepolia.etherscan.io/tx/0x6d07f993f7839b8db4e691bb3fe6eae8713e64a88e866e315c9ed65b84745ad4) |
| mistle | `0x860ea75A29E55a7b473b7462AC39824decC117B3` | [`0x032dd1f7…`](https://sepolia.etherscan.io/tx/0x032dd1f749ba4b99c9ee849bed48a42d088fa2e6f55df3d8536795fe3da2cbcc) |
| pepper | `0x509B47ec6a92C89b07DCEFf2997A90b230F718B9` | [`0xa9650a52…`](https://sepolia.etherscan.io/tx/0xa9650a5204828d33cd08144a0c724fdd6d0dea6236557bf3c015f19da7d35f81) |
| snowdrop | `0x54a872EA1F8b3DB3d049c0303a0d8673576956b7` | [`0xb3b06c47…`](https://sepolia.etherscan.io/tx/0xb3b06c47b022bc632329c2bd505404c513691c0477b8d453fad08a4b2cfd264f) |

Exit-gate evidence on Sepolia: tinsel writing its own `non.status` reverts with `EACUnauthorizedAccountRoles(keccak256("non.status"), ROLE_SET_TEXT, tinsel)` (selector `0x4b27a133`), tx [`0x5cd38596…`](https://sepolia.etherscan.io/tx/0x5cd38596d9c5956cabe8cec4f199437c3269bc1533a943d6c9c6157922b0acc2) (status 0).

Uniswap v4 on Sepolia (`scripts/uniswap-sepolia.sh`, 2026-12-06). Sepolia USDC = Circle's `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` ([Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses), "Testnet" table; on-chain `symbol()` = USDC, 6 dp). v4 sources: `Uniswap/v4-periphery@c6e4754` with `v4-core@59d3ecf` (1.0.2), submodule `contracts/lib/v4-periphery`.

| Item | Address / id | Evidence |
|---|---|---|
| **`ElfGateHook`** (flags 0x2AC0: beforeInitialize, before add/remove liquidity, before/after swap; registry = SantaRegistrar; settlement = USDC; epochs = production clock genesis 1796479722 / 21600 s; cap 100 USDC per elf per epoch; admin and liquidity manager = deployer) | `0xb9d7FC1068b8D205F5C3Ee1132f9B51594612ac0` | CREATE2 via `0x4e59b44847b379578588920cA78FbF26c0B4956C`, salt `0x5b3466b2…50b5`, tx [`0x30b77a44…`](https://sepolia.etherscan.io/tx/0x30b77a44a5de8f1dab494cbcc77fdce324e0bc9b323af9d904b36e9d8ebaa783) |
| **`ElfCheckout`** (admin = deployer) | `0x2a0A9fffc41866a70999460a77AA4ef48eEBF8A3` | [Etherscan](https://sepolia.etherscan.io/address/0x2a0A9fffc41866a70999460a77AA4ef48eEBF8A3) (`forge create`); route set [`0x412750e0…`](https://sepolia.etherscan.io/tx/0x412750e0d0fc69e0b4858177b938d237240ee99a683680bdad772b55c54a8c1b) |
| Trusted routers (`msgSender()`) | ElfCheckout, PositionManager, UniversalRouter 2.1.2 | [`0x37bbaa30…`](https://sepolia.etherscan.io/tx/0x37bbaa30f12b3803f5f312279599be1e8ed95de5b14235a5bf7d024b17b7e9ae), [`0xc257abb7…`](https://sepolia.etherscan.io/tx/0xc257abb7cb83d69733959a8888212b7eeecb3f3477fafb109e3b0d7099c90693), [`0x1322b216…`](https://sepolia.etherscan.io/tx/0x1322b216e2b331c1312cfe36b2dcfe47e09ca018f118276066a206b746ba914f) |
| Fleet settlement pool ETH/USDC (dynamic fee, tick spacing 60, start tick -196260 ≈ 3000 USDC/ETH) | pool id `0x5d27143d03aceafa412cb7570889c0769cb94b62564ca167ad8f622df33233fa` | initialize [`0xc067305d…`](https://sepolia.etherscan.io/tx/0xc067305d8cca42a40f4055d54242d084aaf5a4153a62fe5586eb6598c6adad24); liquidity L = 1.3e12 in ticks [-202260, -190260] via PositionManager [`0xac3a99b4…`](https://sepolia.etherscan.io/tx/0xac3a99b476da0ed97354616647df5ac0b22ae854df366d34b4eea4fd778dd00b) |
| First checkout payment (smoke test by the deployer, not outside revenue): 0.0001 ETH → tinsel received 0.297740 USDC | — | [`0xb2f52eda…`](https://sepolia.etherscan.io/tx/0xb2f52edabea665902d4e71602beb4fbe2a8bc00211c875095efccf1ab4526783) |

