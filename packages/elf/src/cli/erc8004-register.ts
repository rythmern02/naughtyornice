import { readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  parseAbi,
  parseEventLogs,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { z } from "zod";
import { FleetEntry, keyVarOf, labelOf } from "../fleet-main.js";

/**
 * ERC-8004 identity (docs/IDENTITY.md): each elf mints its own agent NFT in the Identity Registry
 * on Hedera testnet, signing with its own key and paying its own gas, so the elf (not Santa) owns
 * its identity and the registry's `agentWallet` is the account it is paid at. `agentURI` is the
 * registration file the elf serves. The agentId goes into fleet/elves.json; the elf then shows it
 * on its card. Re-running checks what is registered and mints only what is missing.
 *   pnpm -F @non/elf erc8004-register [label ...] [--dry-run]
 */
const Env = z.object({
  HEDERA_TESTNET_RPC_URL: z.url(),
  ERC8004_IDENTITY_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  FLEET_PUBLIC_URL: z.url(),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
});
const env = Env.parse(process.env);
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = new Set(args.filter((a) => !a.startsWith("--")));
const registry = env.ERC8004_IDENTITY_REGISTRY as Hex;

// github.com/erc-8004/erc-8004-contracts abis/IdentityRegistry.json (the subset we call)
const abi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

const transport = http(env.HEDERA_TESTNET_RPC_URL);
const pub = createPublicClient({ chain: hederaTestnet, transport });
const fleet = z.array(FleetEntry).parse(JSON.parse(readFileSync(env.FLEET_PATH, "utf8")));
const site = env.FLEET_PUBLIC_URL.replace(/\/$/, "");

for (const entry of fleet) {
  const label = labelOf(entry.name);
  if (only.size > 0 && !only.has(label)) continue;
  const raw = process.env[keyVarOf(label)];
  if (!raw) throw new Error(`${keyVarOf(label)} is not set`);
  const account = privateKeyToAccount(`0x${raw.replace(/^0x/, "")}` as Hex);
  const uri = `${site}/elves/${label}/registration.json`;

  if (entry.erc8004AgentId !== undefined) {
    const id = BigInt(entry.erc8004AgentId);
    const [owner, tokenUri, wallet] = await Promise.all([
      pub.readContract({ address: registry, abi, functionName: "ownerOf", args: [id] }),
      pub.readContract({ address: registry, abi, functionName: "tokenURI", args: [id] }),
      pub.readContract({ address: registry, abi, functionName: "getAgentWallet", args: [id] }),
    ]);
    const ok =
      owner.toLowerCase() === account.address.toLowerCase() &&
      wallet.toLowerCase() === account.address.toLowerCase() &&
      tokenUri === uri;
    console.log(
      `${entry.name}: agentId ${id} ${ok ? "ok" : "MISMATCH"} (owner ${owner}, wallet ${wallet}, uri ${tokenUri})`,
    );
    if (!ok) process.exitCode = 1;
    continue;
  }

  if (dryRun) {
    const { result } = await pub.simulateContract({
      account,
      address: registry,
      abi,
      functionName: "register",
      args: [uri],
    });
    console.log(`${entry.name}: would mint agentId ${result} -> ${uri}`);
    continue;
  }
  const wallet = createWalletClient({ account, chain: hederaTestnet, transport });
  const hash = await wallet.writeContract({
    address: registry,
    abi,
    functionName: "register",
    args: [uri],
  });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${entry.name}: register reverted (${hash})`);
  const [event] = parseEventLogs({ abi, logs: receipt.logs, eventName: "Registered" });
  if (!event) throw new Error(`${entry.name}: no Registered event in ${hash}`);
  entry.erc8004AgentId = Number(event.args.agentId);
  // save at once: a later failure must not lose a mint (re-running would mint a duplicate)
  writeFileSync(env.FLEET_PATH, `${JSON.stringify(fleet, null, 2)}\n`);
  console.log(`${entry.name}: minted agentId ${event.args.agentId} tx ${hash}`);
}
