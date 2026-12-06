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
import { sepolia } from "viem/chains";
import { z } from "zod";

/**
 * Resolve every fleet elf by ENS on Sepolia through the UniversalResolver, the way any ENS client
 * would, and check it against SantaRegistrar and the committed genome files:
 *   addr        = the elf's account in SantaRegistrar
 *   non.genome  = hash of fleet/genomes/<label>.json
 *   non.status  = the last bridged verdict word (or NEWBORN)
 *   agent-endpoint[web], written by the elf itself
 * Read-only; needs no key.  pnpm -F @non/indexer ens-check
 */
const Env = z.object({
  SEPOLIA_RPC_URL: z.url(),
  SANTA_REGISTRAR_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  UNIVERSAL_RESOLVER: z.string().default("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  GENOME_DIR: z.string().default("../../fleet/genomes"),
});
const env = Env.parse(process.env);
const client = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const registrar = parseAbi([
  "function elfOf(bytes32) view returns (address account, address resolver, uint8 status, string verdict)",
  "function elfName(string label) view returns (bytes)",
]);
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

const fleet = JSON.parse(readFileSync(env.FLEET_PATH, "utf8")) as Array<{ name: string }>;
let bad = 0;
for (const { name } of fleet) {
  const label = name.split(".")[0] as string;
  const [account, , status] = await client.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrar,
    functionName: "elfOf",
    args: [keccak256(toBytes(label))],
  });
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
  const expected = genomeHash(
    Genome.parse(JSON.parse(readFileSync(`${env.GENOME_DIR}/${label}.json`, "utf8"))),
  );
  const problems = [
    status === 1 ? null : `registrar status ${status}`,
    addr.toLowerCase() === account.toLowerCase() ? null : `addr ${addr} != ${account}`,
    genome.toLowerCase() === expected.toLowerCase() ? null : `non.genome ${genome} != ${expected}`,
    verdict ? null : "no non.status",
  ].filter(Boolean);
  if (problems.length) bad += 1;
  console.log(
    `${problems.length ? "FAIL" : "OK  "} ${name.padEnd(34)} addr ${addr} status ${verdict.padEnd(8)} ${endpoint}${problems.length ? `  <- ${problems.join("; ")}` : ""}`,
  );
}
console.log(bad === 0 ? `ens OK: ${fleet.length} elves resolve` : `ens FAIL: ${bad} elves`);
process.exit(bad === 0 ? 0 : 1);
