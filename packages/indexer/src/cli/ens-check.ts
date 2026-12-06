import { readFileSync } from "node:fs";
import { Genome, genomeHash } from "@non/shared";
import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  namehash,
  parseAbi,
  toBytes,
} from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { z } from "zod";

/**
 * Resolve every fleet elf by ENS on Sepolia through the UniversalResolver, the way any ENS client
 * would, and check it against SantaRegistrar and the committed genome files:
 *   addr        = the elf's account in SantaRegistrar
 *   non.genome  = hash of fleet/genomes/<label>.json
 *   non.status  = the last bridged verdict word (or NEWBORN)
 *   agent-endpoint[web], written by the elf itself
 *   agent-context.erc8004 (when the elf has one): its ERC-8004 agent on Hedera is owned by the
 *     elf's own account and points at the same agentURI (docs/IDENTITY.md)
 * A pruned elf is checked the other way round: its live name must no longer resolve, and its
 * tombstone <label>.graveyard.<root> must hold coal = 1, non.status = PRUNED, its final books and
 * its account as addr.
 * Read-only; needs no key.  pnpm -F @non/indexer ens-check
 */
const Env = z.object({
  SEPOLIA_RPC_URL: z.url(),
  SANTA_REGISTRAR_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  UNIVERSAL_RESOLVER: z.string().default("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"),
  HEDERA_TESTNET_RPC_URL: z.url().default("https://testnet.hashio.io/api"),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  GENOME_DIR: z.string().default("../../fleet/genomes"),
});
const env = Env.parse(process.env);
const client = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const registrar = parseAbi([
  "function elfOf(bytes32) view returns (address account, address resolver, uint8 status, string verdict)",
  "function elfName(string label) view returns (bytes)",
  "function graveyardSuffix() view returns (bytes)",
]);
const PRUNED = 2; // SantaRegistrar.Status: None, Alive, Pruned
const hedera = createPublicClient({
  chain: hederaTestnet,
  transport: http(env.HEDERA_TESTNET_RPC_URL),
});
const identity = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
]);

/** The elf's ERC-8004 binding, as its own card in ENS states it; null if it has none. */
async function checkIdentity(context: string, account: string): Promise<string | null> {
  let card: { erc8004?: { agentRegistry?: string; agentId?: number; agentURI?: string } };
  try {
    card = JSON.parse(context);
  } catch {
    return "agent-context is not JSON";
  }
  const id = card.erc8004;
  if (!id) return null;
  const m = /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(id.agentRegistry ?? "");
  if (!m || m[1] !== String(hederaTestnet.id) || id.agentId === undefined)
    return `erc8004 ${id.agentRegistry} is not a Hedera testnet registry`;
  const registry = m[2] as Hex;
  const agentId = BigInt(id.agentId);
  const [owner, uri] = await Promise.all([
    hedera.readContract({
      address: registry,
      abi: identity,
      functionName: "ownerOf",
      args: [agentId],
    }),
    hedera.readContract({
      address: registry,
      abi: identity,
      functionName: "tokenURI",
      args: [agentId],
    }),
  ]);
  if (owner.toLowerCase() !== account.toLowerCase()) return `erc8004 #${agentId} owner ${owner}`;
  if (uri !== id.agentURI) return `erc8004 #${agentId} uri ${uri}`;
  return null;
}

const ur = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const records = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function text(bytes32 node, string key) view returns (string)",
]);

async function resolve(dns: Hex, fn: "addr" | "text", args: readonly unknown[]): Promise<string> {
  const data = encodeFunctionData({ abi: records, functionName: fn, args } as never);
  const [out] = await client.readContract({
    address: env.UNIVERSAL_RESOLVER as Hex,
    abi: ur,
    functionName: "resolve",
    args: [dns, data],
  });
  return decodeFunctionResult({ abi: records, functionName: fn, data: out } as never) as string;
}

/** A pruned elf: the live name is gone and the graveyard tombstone holds its books. */
async function checkGrave(name: string, label: string, account: string): Promise<string[]> {
  const problems: string[] = [];
  const live = await client
    .readContract({
      address: env.SANTA_REGISTRAR_ADDRESS as Hex,
      abi: registrar,
      functionName: "elfName",
      args: [label],
    })
    .then((dns) => resolve(dns, "addr", [namehash(name)]))
    .catch(() => null);
  if (live && live.toLowerCase() === account.toLowerCase())
    problems.push("live name still resolves to the elf");
  const suffix = await client.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrar,
    functionName: "graveyardSuffix",
  });
  const grave =
    `0x${label.length.toString(16).padStart(2, "0")}${Buffer.from(label).toString("hex")}${suffix.slice(2)}` as Hex;
  const graveName = name.replace(".elves.", ".graveyard.");
  const node = namehash(graveName);
  const [coal, status, books, addr] = await Promise.all([
    resolve(grave, "text", [node, "coal"]),
    resolve(grave, "text", [node, "non.status"]),
    resolve(grave, "text", [node, "non.books"]),
    resolve(grave, "addr", [node]),
  ]).catch((e) => {
    problems.push(
      `tombstone ${graveName} does not resolve (${(e as Error).message.split("\n")[0]})`,
    );
    return ["", "", "", ""];
  });
  if (problems.length) return problems;
  if (coal !== "1") problems.push(`coal ${coal}`);
  if (status !== "PRUNED") problems.push(`tombstone non.status ${status}`);
  if (!books) problems.push("no non.books");
  if (addr.toLowerCase() !== account.toLowerCase()) problems.push(`tombstone addr ${addr}`);
  console.log(
    `${problems.length ? "FAIL" : "OK  "} ${name.padEnd(34)} PRUNED: live name gone; tombstone ${graveName} coal=${coal} books ${books.slice(0, 40)}${problems.length ? `  <- ${problems.join("; ")}` : ""}`,
  );
  return problems;
}

const fleet = JSON.parse(readFileSync(env.FLEET_PATH, "utf8")) as Array<{ name: string }>;
let bad = 0;
let pruned = 0;
for (const { name } of fleet) {
  const label = name.split(".")[0] as string;
  const [account, , status] = await client.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrar,
    functionName: "elfOf",
    args: [keccak256(toBytes(label))],
  });
  if (status === PRUNED) {
    pruned += 1;
    if ((await checkGrave(name, label, account)).length) bad += 1;
    continue;
  }
  const dns = await client.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrar,
    functionName: "elfName",
    args: [label],
  });
  const node = namehash(name);
  const addr = await resolve(dns, "addr", [node]);
  const genome = await resolve(dns, "text", [node, "non.genome"]);
  const verdict = await resolve(dns, "text", [node, "non.status"]);
  const endpoint = await resolve(dns, "text", [node, "agent-endpoint[web]"]);
  const context = await resolve(dns, "text", [node, "agent-context"]);
  const idProblem = await checkIdentity(context, account);
  const agentId = (JSON.parse(context || "{}") as { erc8004?: { agentId?: number } }).erc8004
    ?.agentId;
  const expected = genomeHash(
    Genome.parse(JSON.parse(readFileSync(`${env.GENOME_DIR}/${label}.json`, "utf8"))),
  );
  const problems = [
    status === 1 ? null : `registrar status ${status}`,
    addr.toLowerCase() === account.toLowerCase() ? null : `addr ${addr} != ${account}`,
    genome.toLowerCase() === expected.toLowerCase() ? null : `non.genome ${genome} != ${expected}`,
    verdict ? null : "no non.status",
    idProblem,
  ].filter(Boolean);
  if (problems.length) bad += 1;
  console.log(
    `${problems.length ? "FAIL" : "OK  "} ${name.padEnd(34)} addr ${addr} status ${verdict.padEnd(8)} erc8004 ${agentId === undefined ? "-  " : `#${agentId}`} ${endpoint}${problems.length ? `  <- ${problems.join("; ")}` : ""}`,
  );
}
console.log(
  bad === 0
    ? `ens OK: ${fleet.length - pruned} living elves resolve${pruned ? `, ${pruned} pruned elves are in the graveyard` : ""}`
    : `ens FAIL: ${bad} elves`,
);
process.exit(bad === 0 ? 0 : 1);
