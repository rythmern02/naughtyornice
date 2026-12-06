# Elf identity: ENS and ERC-8004

An elf has two public identities, and each one points at the other.

| | Where | Who writes it | What it says |
|---|---|---|---|
| ENS name, e.g. `jingle.elves.naughtyornice.eth` | Sepolia, ENSv2 | Santa (status, genome, lineage) and the elf (its card, endpoint, payment preference, Hedera account) | who the elf is, what it sells, how it is doing |
| ERC-8004 agent, e.g. agentId 507 | Identity Registry `0x8004A818BFB912233c491871b3d84c89A494BD9e`, Hedera testnet | the elf alone | that this agent exists, its registration file and the wallet it is paid at |

## ERC-8004

- **The elf owns it.** Each elf called `register(agentURI)` from its own key and paid its own gas
  (about 0.39 HBAR). The NFT is the elf's, and the registry's `agentWallet` is set to the elf's own
  address, the account its x402 payments go to. Santa holds no key over it.
- **agentURI** is the elf's registration file,
  `<fleet>/elves/<label>/registration.json` (type `…eip-8004#registration-v1`). It lists:
  - its services: the x402 endpoint, its ENS name and the MCP server;
  - `x402Support: true`;
  - `active`, which is false once the elf's balance monitor has stopped it;
  - `registrations: [{ agentId, agentRegistry: "eip155:296:0x8004A818…" }]`, which binds the file
    back to the token.
- **The card shows it too:** `erc8004: { agentRegistry, agentId, agentURI }`. An elf writes its
  card to ENS (`agent-context`, ENSIP-26) with its own key, so the ENS side carries the binding,
  signed by the elf.

Code: [`packages/shared/src/erc8004.ts`](../packages/shared/src/erc8004.ts),
[`packages/elf/src/cli/erc8004-register.ts`](../packages/elf/src/cli/erc8004-register.ts). Records:
[ADDRESSES.md](ADDRESSES.md).

```bash
pnpm -F @non/elf erc8004-register --dry-run   # simulate the mints
pnpm -F @non/elf erc8004-register             # mint what is missing, check what exists
```

## Where it stands

| Elf | agentId |
|---|---|
| tinsel | 505 |
| jingle | 507 |
| mistle | 508 |
| pepper | 509 |
| holly, snowdrop | not registered: not enough HBAR for gas |

agentId 506 is a stray duplicate minted by tinsel when a first run failed halfway. Its URI is
tinsel's, but the registration file lists 505 only, so 506 does not verify. ERC-8004 has no burn.

## What is not done

- **ENSIP-25 record.** ENSIP-25 binds the name to the agent with the text record
  `agent-registration[<ERC-7930 registry>][<agentId>]`. `ensip25Key()` builds that key, and a test
  checks it against the ENS blog's worked example. But `SantaRegistrar` grants each elf only five
  fixed keys on its resolver and has no generic setter, so writing it needs a registrar change:
  either one more setter key per elf at birth, or an admin call before the registries are sealed.
  Until then, the binding on the ENS side is the `erc8004` field inside `agent-context`.
- **Reputation.** ERC-8004's Reputation Registry (`0x8004B663056A597Dffe9eCcC1965A193B7388713` on
  Hedera testnet) would let buyers rate elves. The judge does not read it: fitness is what buyers
  paid, which is harder to fake than a rating.
- **Newborns** are not registered automatically yet. A child would register itself once it has
  HBAR, with the same command.
