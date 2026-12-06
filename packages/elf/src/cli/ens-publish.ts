import { readFileSync } from "node:fs";
import {
  canonicalJson,
  ENS_KEYS,
  ENSIP28_TYPES,
  encodeConsent,
  encodeOwnedAccounts,
  ensip28Domain,
  Genome,
} from "@non/shared";
import {
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  keccak256,
  namehash,
  parseAbi,
  toBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { z } from "zod";

/**
 * Each elf writes the records it owns on its own ENSv2 resolver, signing with its own key
 * (PRD § ENSv2 spec; SantaRegistrar grants it these keys and nothing else):
 *   agent-context        ENSIP-26  the elf's public card (JSON)
 *   agent-endpoint[web]  ENSIP-26  its x402 service URL
 *   payment-preference   ENSIP-31  its genome's pay_in (ERC-7930)
 *   accounts[296] (+consent)  ENSIP-28  its Hedera account's EVM alias, with an EIP-712 consent
 * The elf's Sepolia address is the same key as its Hedera ECDSA account, so it pays its own gas.
 *   pnpm -F @non/elf ens-publish [label ...] [--dry-run] [--context-only]
 * --context-only rewrites agent-context alone (after the card changed, e.g. an ERC-8004 agentId).
 */
const Env = z.object({
  SEPOLIA_RPC_URL: z.url(),
  SANTA_REGISTRAR_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  FLEET_PUBLIC_URL: z.url(),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  GENOME_DIR: z.string().default("../../fleet/genomes"),
  /** ENSIP-28 caps consent at 2 years; we sign for 1. */
  ENS_CONSENT_DAYS: z.coerce.number().int().positive().max(730).default(365),
});
const env = Env.parse(process.env);
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const contextOnly = args.includes("--context-only");
const only = new Set(args.filter((a) => !a.startsWith("--")));
const HEDERA_CHAIN = 296;

const registrarAbi = parseAbi([
  "function elfOf(bytes32) view returns (address account, address resolver, uint8 status, string verdict)",
  "function elfName(string label) view returns (bytes)",
]);
const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
]);

const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const fleet = JSON.parse(readFileSync(env.FLEET_PATH, "utf8")) as Array<{ name: string }>;

for (const row of fleet) {
  const label = row.name.split(".")[0] as string;
  if (only.size > 0 && !only.has(label)) continue;
  const raw = process.env[`ELF_${label.toUpperCase()}_PRIVATE_KEY`];
  if (!raw) throw new Error(`ELF_${label.toUpperCase()}_PRIVATE_KEY is not set`);
  const account = privateKeyToAccount(`0x${raw.replace(/^0x/, "")}` as Hex);
  const [elfAccount, resolver] = await pub.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrarAbi,
    functionName: "elfOf",
    args: [keccak256(toBytes(label))],
  });
  if (elfAccount.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(
      `${label}: registered account ${elfAccount} is not this key's ${account.address}`,
    );
  }
  const dnsName = await pub.readContract({
    address: env.SANTA_REGISTRAR_ADDRESS as Hex,
    abi: registrarAbi,
    functionName: "elfName",
    args: [label],
  });

  const base = `${env.FLEET_PUBLIC_URL.replace(/\/$/, "")}/elves/${label}`;
  const card = (await (await fetch(base)).json()) as Record<string, unknown> & { service: string };
  const genome = Genome.parse(JSON.parse(readFileSync(`${env.GENOME_DIR}/${label}.json`, "utf8")));
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + env.ENS_CONSENT_DAYS * 86400);
  const signature = await account.signTypedData({
    domain: ensip28Domain(sepolia.id),
    types: ENSIP28_TYPES,
    primaryType: "Consent",
    message: {
      node: namehash(row.name),
      accountChainId: BigInt(HEDERA_CHAIN),
      account: account.address,
      expiresAt,
    },
  });
  const all: Array<{ fn: "setText" | "setData"; key: string; value: string }> = [
    { fn: "setText", key: ENS_KEYS.context, value: canonicalJson(card as never) },
    { fn: "setText", key: ENS_KEYS.endpoint, value: `${base}/${card.service}` },
    { fn: "setData", key: ENS_KEYS.paymentPreference, value: genome.pay_in },
    {
      fn: "setData",
      key: ENS_KEYS.accounts(HEDERA_CHAIN),
      value: encodeOwnedAccounts([account.address]),
    },
    {
      fn: "setData",
      key: ENS_KEYS.accountConsent(HEDERA_CHAIN, account.address),
      value: encodeConsent(expiresAt, signature),
    },
  ];

  const writes = contextOnly ? all.filter((w) => w.key === ENS_KEYS.context) : all;
  console.log(`${row.name} (resolver ${resolver}, signer ${account.address})`);
  if (dryRun) {
    for (const w of writes) {
      // simulate each write as the elf: proves the role grant without spending gas
      await pub.simulateContract({
        account,
        address: resolver,
        abi: resolverAbi,
        functionName: w.fn,
        args: [dnsName, w.key, w.value as never],
      });
      console.log(
        `  ok (simulated) ${w.key} = ${w.value.slice(0, 80)}${w.value.length > 80 ? "…" : ""}`,
      );
    }
    continue;
  }
  const wallet = createWalletClient({
    account,
    chain: sepolia,
    transport: http(env.SEPOLIA_RPC_URL),
  });
  for (const w of writes) {
    const hash = await wallet.writeContract({
      address: resolver,
      abi: resolverAbi,
      functionName: w.fn,
      args: [dnsName, w.key, w.value as never],
    });
    const r = await pub.waitForTransactionReceipt({ hash });
    console.log(`  ${r.status} ${w.key} ${hash}`);
  }
}
