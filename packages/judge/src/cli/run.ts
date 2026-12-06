import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { AccountId, Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { loadFleet, MirrorLedgerSource, reconcile, SepoliaCheckoutSource } from "@non/indexer";
import { canonicalHash, canonicalJson, Genome, HEDERA_TESTNET, toAtomic, USDC } from "@non/shared";
import { createPublicClient, createWalletClient, defineChain, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { type ElfState, type JudgedLine, judge } from "../judge.js";
import { type QuantumEvidence, quantumEvidence, revenueCounts } from "../quantum.js";

/**
 * Judge one closed epoch (PRD § The epoch loop, steps 4-6):
 *  check it once  - read every non.ledger line in the epoch window;
 *  check it twice - reconcile each against Mirror Node; unmatched lines never count;
 *  judge          - deterministic fitness and verdicts; write the verdict as evidence.
 * With --publish: post EPOCH_VERDICT to non.santa and commit its hash on SantaEpoch.
 * Quantum canary (docs/POST_QUANTUM.md): if QuantumCanary tripped before the window's end, revenue
 * after the trip counts only with an ML-DSA attestation, and elves with no pre-trip ML-DSA key are
 * pruned. --canary-drill <unix> pretends it tripped then: a dry run only, written to a separate file.
 *   pnpm -F @non/judge run-epoch [epoch] [--publish | --verify | --canary-drill <unix>]
 */
const Env = z.object({
  HEDERA_MIRROR_URL: z.url(),
  NON_LEDGER_TOPIC_ID: z.string(),
  NON_SANTA_TOPIC_ID: z.string().optional(),
  EPOCH_GENESIS_UNIX: z.coerce.number().int(),
  EPOCH_SECONDS: z.coerce.number().int().positive(),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  GENOME_DIR: z.string().default("../../fleet/genomes"),
  SUPPLIERS_PATH: z.string().default("../../fleet/suppliers.json"),
  MODELS_PATH: z.string().default("../../fleet/models.json"),
  /** Committed judge config: excluded (builder) payers and minimum capital (fleet/judge.json). */
  JUDGE_CONFIG_PATH: z.string().default("../../fleet/judge.json"),
  /** Pin the verdict's judgeVersion (verify mode sets it to the published verdict's). */
  JUDGE_VERSION: z.string().optional(),
  EVIDENCE_DIR: z.string().default("../../evidence/verdicts"),
  SANTA_OPERATOR_ACCOUNT_ID: z.string().optional(),
  SANTA_OPERATOR_PRIVATE_KEY: z.string().optional(),
  SANTA_EPOCH_ADDRESS: z.string().optional(),
  HEDERA_TESTNET_RPC_URL: z.string().default("https://testnet.hashio.io/api"),
  /** Sepolia checkout revenue (PRD § Uniswap spec); without these, Sepolia lines stay unmatched. */
  SEPOLIA_RPC_URL: z.string().optional(),
  ELF_CHECKOUT_ADDRESS: z.string().optional(),
  SEPOLIA_USDC_ADDRESS: z.string().default("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
  /** QuantumCanary on Hedera testnet (docs/ADDRESSES.md section 12). */
  QUANTUM_CANARY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
});
const env = Env.parse(process.env);
const args = process.argv.slice(2);
const publish = args.includes("--publish");
/** --verify: recompute and compare with the published verdict (HCS and SantaEpoch). Read-only. */
const verify = args.includes("--verify");
if (publish && verify) throw new Error("--publish and --verify are exclusive");
const drillArg = args.indexOf("--canary-drill");
const drillAt = drillArg >= 0 ? Number(args[drillArg + 1]) : null;
if (drillAt !== null && (!Number.isInteger(drillAt) || drillAt <= 0))
  throw new Error("--canary-drill needs a unix time");
if (drillAt !== null && (publish || verify))
  throw new Error("--canary-drill is a dry run: it cannot be published or verified");
const judgeConfig = z
  .object({
    excludedPayers: z.array(z.object({ id: z.string(), what: z.string() })),
    minCapitalUsdc: z.string(),
  })
  .parse(JSON.parse(readFileSync(env.JUDGE_CONFIG_PATH, "utf8")));
const nowEpoch = Math.floor((Date.now() / 1000 - env.EPOCH_GENESIS_UNIX) / env.EPOCH_SECONDS);
const epoch = Number(
  args.find((a, i) => /^\d+$/.test(a) && !(drillArg >= 0 && i === drillArg + 1)) ?? nowEpoch - 1,
);
if (epoch >= nowEpoch) throw new Error(`epoch ${epoch} has not closed (current ${nowEpoch})`);
const from = env.EPOCH_GENESIS_UNIX + epoch * env.EPOCH_SECONDS;
const to = from + env.EPOCH_SECONDS;
const ts = (s: number) => `${s}.000000000`;
const inWindow = (t?: string) => t !== undefined && t >= ts(from) && t < ts(to);
const usdc = USDC[HEDERA_TESTNET].tokenId;
const mirror = env.HEDERA_MIRROR_URL;

async function usdcAt(account: string, second: number): Promise<bigint> {
  const r = await fetch(`${mirror}/api/v1/balances?account.id=${account}&timestamp=lte:${second}`);
  const j = (await r.json()) as {
    balances: Array<{ tokens: Array<{ token_id: string; balance: number }> }>;
  };
  return BigInt(j.balances[0]?.tokens.find((t) => t.token_id === usdc)?.balance ?? 0);
}

/** K: mean of 12 evenly spaced Mirror balance snapshots across the epoch. */
async function averageCapital(account: string): Promise<bigint> {
  const n = 12;
  let sum = 0n;
  for (let i = 0; i < n; i++)
    sum += await usdcAt(account, from + Math.floor(((i + 0.5) * env.EPOCH_SECONDS) / n));
  return sum / BigInt(n);
}

/** Published EPOCH_VERDICT messages on non.santa, by epoch (chunked messages reassembled). */
async function publishedVerdicts(): Promise<Map<number, { seq: number; body: string }>> {
  const out = new Map<number, { seq: number; body: string }>();
  if (!env.NON_SANTA_TOPIC_ID) return out;
  for await (const m of new MirrorLedgerSource(mirror).wholeMessages(env.NON_SANTA_TOPIC_ID)) {
    try {
      const v = JSON.parse(m.body) as { type?: string; epoch?: number };
      // the first verdict for an epoch is the one committed on SantaEpoch (publish is once-only)
      if (v.type === "EPOCH_VERDICT" && typeof v.epoch === "number" && !out.has(v.epoch))
        out.set(v.epoch, { seq: m.sequenceNumber, body: m.body });
    } catch {
      // foreign message: not a verdict we can read
    }
  }
  return out;
}
const published = await publishedVerdicts();

function previousNegative(): Set<string> {
  const out = new Set<string>();
  const prev = published.get(epoch - 1);
  if (!prev) return out;
  const v = JSON.parse(prev.body) as { elves?: Array<{ elf: string; fitness: string }> };
  for (const e of v.elves ?? []) if (e.fitness.startsWith("-")) out.add(e.elf);
  return out;
}

const fleetRows = JSON.parse(readFileSync(env.FLEET_PATH, "utf8")) as Array<{
  name: string;
  hederaAccountId: string;
  bornEpoch?: number;
}>;
const report = await reconcile({
  source: new MirrorLedgerSource(mirror),
  topicId: env.NON_LEDGER_TOPIC_ID,
  network: HEDERA_TESTNET,
  fleet: loadFleet(env.FLEET_PATH),
  checkouts:
    env.SEPOLIA_RPC_URL && env.ELF_CHECKOUT_ADDRESS
      ? new SepoliaCheckoutSource(
          env.SEPOLIA_RPC_URL,
          env.ELF_CHECKOUT_ADDRESS as `0x${string}`,
          env.SEPOLIA_USDC_ADDRESS as `0x${string}`,
        )
      : undefined,
});
/** A Sepolia payer is an EVM address; an elf's own EVM alias is that elf (fleet, not outside). */
const accountOfAlias = new Map<string, string>();
for (const row of fleetRows) {
  const a = (await (await fetch(`${mirror}/api/v1/accounts/${row.hederaAccountId}`)).json()) as {
    evm_address?: string;
  };
  if (a.evm_address) accountOfAlias.set(a.evm_address.toLowerCase(), row.hederaAccountId);
}
const hederaChain = defineChain({
  id: 296,
  name: "Hedera testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [env.HEDERA_TESTNET_RPC_URL] } },
});
/** When the canary tripped (unix seconds), 0 if it has not. Only a trip before `to` matters. */
async function canaryTrippedAt(): Promise<number> {
  if (drillAt !== null) return drillAt;
  if (!env.QUANTUM_CANARY_ADDRESS) return 0;
  const t = await createPublicClient({ chain: hederaChain, transport: http() }).readContract({
    address: env.QUANTUM_CANARY_ADDRESS as `0x${string}`,
    abi: parseAbi(["function trippedAt() view returns (uint64)"]),
    functionName: "trippedAt",
  });
  return Number(t);
}
const trippedAt = await canaryTrippedAt();
const quantumOn = trippedAt > 0 && trippedAt < to;
let evidence: QuantumEvidence | null = null;
const ledgerBodies = new Map<number, Record<string, unknown>>();
if (quantumOn) {
  const src = new MirrorLedgerSource(mirror);
  const decisionsOf = JSON.parse(readFileSync(env.FLEET_PATH, "utf8")) as Array<{
    name: string;
    decisionsTopicId?: string;
  }>;
  const elvesDecisions = [];
  for (const row of decisionsOf) {
    const decisions = [];
    if (row.decisionsTopicId)
      for await (const m of src.wholeMessages(row.decisionsTopicId)) decisions.push(m);
    elvesDecisions.push({ elf: row.name, decisions });
  }
  evidence = quantumEvidence({ trippedAt, windowTo: ts(to), elves: elvesDecisions });
  for await (const m of src.topicMessages(env.NON_LEDGER_TOPIC_ID)) {
    try {
      ledgerBodies.set(m.sequenceNumber, JSON.parse(m.body));
    } catch {
      // not a ledger line
    }
  }
  console.log(
    `quantum canary tripped at ${trippedAt}${drillAt !== null ? " (DRILL)" : ""}: ML-DSA keys for ${evidence.keyed.size} elves; unsafe: ${evidence.unsafe.join(", ") || "none"}`,
  );
}
const payerId = (cp: string) =>
  cp.startsWith("0x") ? (accountOfAlias.get(cp.toLowerCase()) ?? cp.toLowerCase()) : cp;
const lines: JudgedLine[] = [];
const flags: Record<string, string[]> = {};
for (const r of report.results) {
  if (r.ok) {
    if (r.token !== "USDC" || !inWindow(r.txConsensusTimestamp)) continue;
    const body = ledgerBodies.get(r.seq);
    if (
      evidence &&
      r.type === "REVENUE" &&
      !(
        body &&
        r.consensusTimestamp &&
        revenueCounts({ line: body, lineConsensus: r.consensusTimestamp, trippedAt, evidence })
      )
    ) {
      flags[r.elf] ??= [];
      flags[r.elf]?.push(`PQ_UNATTESTED:${r.seq}`);
      continue;
    }
    lines.push({
      type: r.type,
      elf: r.elf,
      counterparty: payerId(r.counterparty),
      amountAtomic: toAtomic(r.amount, 6),
      hederaTxId: r.hederaTxId,
    });
  } else if (r.elf && inWindow(r.consensusTimestamp)) {
    const code = /already claimed/.test(r.reason) ? "DUPLICATE_LINE" : "UNMATCHED_LINE";
    flags[r.elf] ??= [];
    flags[r.elf]?.push(`${code}:${r.seq}`);
  }
}

const prevNeg = previousNegative();
const elves: ElfState[] = [];
for (const row of fleetRows) {
  const label = row.name.split(".")[0] as string;
  elves.push({
    elf: row.name,
    account: row.hederaAccountId,
    bornEpoch: row.bornEpoch ?? 0,
    genome: Genome.parse(JSON.parse(readFileSync(`${env.GENOME_DIR}/${label}.json`, "utf8"))),
    prevNegative: prevNeg.has(row.name),
    capitalAtomic: await averageCapital(row.hederaAccountId),
    balanceAtomic: await usdcAt(row.hederaAccountId, to - 1),
  });
}

const out = judge({
  epoch,
  judgeVersion:
    env.JUDGE_VERSION ??
    (verify
      ? (JSON.parse(published.get(epoch)?.body ?? "{}") as { judgeVersion?: string }).judgeVersion
      : undefined) ??
    execSync("git rev-parse HEAD").toString().trim(),
  window: { from: ts(from), to: ts(to) },
  ledgerTopic: env.NON_LEDGER_TOPIC_ID,
  elves,
  lines,
  flags,
  excludedPayers: judgeConfig.excludedPayers.map((p) => payerId(p.id)),
  minCapitalAtomic: toAtomic(judgeConfig.minCapitalUsdc, 6),
  registry: {
    suppliers: JSON.parse(readFileSync(env.SUPPLIERS_PATH, "utf8")),
    models: JSON.parse(readFileSync(env.MODELS_PATH, "utf8")),
  },
  ...(evidence && {
    quantum: {
      canary: env.QUANTUM_CANARY_ADDRESS ?? "0x0000000000000000000000000000000000000000",
      trippedAt,
      unsafe: evidence.unsafe,
    },
  }),
});

mkdirSync(env.EVIDENCE_DIR, { recursive: true });
const file = `${env.EVIDENCE_DIR}/epoch-${epoch}${drillAt !== null ? "-canary-drill" : ""}.json`;
writeFileSync(
  file,
  `${JSON.stringify({ hash: out.hash, scoresHash: out.scoresHash, verdict: out.verdict, children: out.children, linesJudged: lines.length }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`,
);
for (const e of out.verdict.elves) {
  console.log(
    `${e.verdict.padEnd(8)} ${e.elf.padEnd(36)} F=${e.fitness} R=${e.revenueExt} C=${e.cost} K=${e.capital} D=${e.payers}${e.flags.length ? ` ${e.flags.join(",")}` : ""}`,
  );
}
console.log(
  `epoch ${epoch} [${from}, ${to}): ${lines.length} matched USDC lines; verdict ${out.hash}; written to ${file}`,
);

if (verify) {
  const pub = published.get(epoch);
  if (!pub) throw new Error(`no published verdict for epoch ${epoch} on ${env.NON_SANTA_TOPIC_ID}`);
  const hcsHash = canonicalHash(JSON.parse(pub.body) as never);
  const chain = hederaChain;
  const onChain = env.SANTA_EPOCH_ADDRESS
    ? (
        await createPublicClient({ chain, transport: http() }).readContract({
          address: env.SANTA_EPOCH_ADDRESS as `0x${string}`,
          abi: parseAbi(["function verdicts(uint256) view returns (bytes32, uint64, bool)"]),
          functionName: "verdicts",
          args: [BigInt(epoch)],
        })
      )[0]
    : null;
  const ok = out.hash === hcsHash && (onChain === null || onChain === out.hash);
  console.log(
    `verify epoch ${epoch}: recomputed ${out.hash}; HCS seq ${pub.seq} ${hcsHash}; SantaEpoch ${onChain ?? "(not checked)"} -> ${ok ? "MATCH" : "MISMATCH"}`,
  );
  if (!ok) process.exitCode = 1;
}

if (publish) {
  if (
    !env.NON_SANTA_TOPIC_ID ||
    !env.SANTA_OPERATOR_ACCOUNT_ID ||
    !env.SANTA_OPERATOR_PRIVATE_KEY ||
    !env.SANTA_EPOCH_ADDRESS
  ) {
    throw new Error(
      "--publish needs NON_SANTA_TOPIC_ID, SANTA_OPERATOR_ACCOUNT_ID, SANTA_OPERATOR_PRIVATE_KEY, SANTA_EPOCH_ADDRESS",
    );
  }
  const key = PrivateKey.fromStringECDSA(env.SANTA_OPERATOR_PRIVATE_KEY.replace(/^0x/, ""));
  const client = Client.forTestnet().setOperator(
    AccountId.fromString(env.SANTA_OPERATOR_ACCOUNT_ID),
    key,
  );
  const sub = await new TopicMessageSubmitTransaction()
    .setTopicId(env.NON_SANTA_TOPIC_ID)
    .setMessage(canonicalJson(out.verdict as never))
    .setMaxChunks(20)
    .execute(client);
  const receipt = await sub.getReceipt(client);
  const uri = `hcs://${env.NON_SANTA_TOPIC_ID}/${receipt.topicSequenceNumber?.toString()}`;
  client.close();
  const chain = defineChain({
    id: 296,
    name: "Hedera testnet",
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [env.HEDERA_TESTNET_RPC_URL] } },
  });
  const account = privateKeyToAccount(`0x${env.SANTA_OPERATOR_PRIVATE_KEY.replace(/^0x/, "")}`);
  const wallet = createWalletClient({ account, chain, transport: http() });
  const pub = createPublicClient({ chain, transport: http() });
  const tx = await wallet.writeContract({
    address: env.SANTA_EPOCH_ADDRESS as `0x${string}`,
    abi: parseAbi(["function publishVerdict(uint256 epoch, bytes32 hash, string uri)"]),
    functionName: "publishVerdict",
    args: [BigInt(epoch), out.hash, uri],
    gas: 200_000n,
  });
  const r = await pub.waitForTransactionReceipt({ hash: tx });
  console.log(`published ${uri}; SantaEpoch.publishVerdict ${tx} (${r.status})`);
}
