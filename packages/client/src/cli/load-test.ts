import { mkdirSync, writeFileSync } from "node:fs";
import { loadFleet, MirrorLedgerSource, reconcile } from "@non/indexer";
import { toAtomic } from "@non/shared";
import { z } from "zod";
import { callElf, hederaSigner } from "../index.js";

/**
 * Phase-2 exit gate load test: N paid calls spread over every elf in the fleet, then reconcile
 * `non.ledger` and check that each settled payment has exactly one matched REVENUE line
 * (none lost, none double-counted). Real payments: refuses to start above LOAD_MAX_SPEND_USDC.
 */
const Env = z.object({
  FLEET_PUBLIC_URL: z.url(),
  BUYER_ACCOUNT_ID: z.string().regex(/^0\.0\.\d+$/),
  BUYER_PRIVATE_KEY: z.string().min(1),
  BUYER_KEY_TYPE: z.enum(["ecdsa", "ed25519"]).default("ecdsa"),
  HEDERA_NETWORK: z.enum(["hedera:testnet", "hedera:mainnet"]).default("hedera:testnet"),
  HEDERA_MIRROR_URL: z.url(),
  NON_LEDGER_TOPIC_ID: z.string().regex(/^0\.0\.\d+$/),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  /** Paid calls to reach. Unpaid failures (refused or failed before settlement) cost nothing and are retried. */
  LOAD_CALLS: z.coerce.number().int().positive().default(200),
  LOAD_MAX_ATTEMPTS: z.coerce.number().int().positive().default(300),
  LOAD_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  LOAD_MAX_SPEND_USDC: z.string().default("6"),
  EVIDENCE_DIR: z.string().default("../../evidence"),
});
const env = Env.parse(process.env);
if (env.HEDERA_NETWORK !== "hedera:testnet") throw new Error("load test runs on testnet only");

/** Inputs per service; rotated so calls are not all identical. */
const INPUTS: Record<string, string[]> = {
  "token-brief": ["token=HBAR", "token=0.0.429274"],
  "news-to-signal": ["topic=HBAR", "topic=BTC"],
  "counterparty-check": [
    "target=https://usevouch.fly.dev/v1/price",
    "target=https://usevouch.fly.dev/v1/signal",
  ],
  "contract-explainer": ["address=0x8004B663056A597Dffe9eCcC1965A193B7388713"],
};

const Card = z.object({
  name: z.string(),
  service: z.string(),
  priceUsdc: z.string(),
  mode: z.string(),
});
const Health = z.object({
  elves: z.array(z.object({ label: z.string(), up: z.boolean(), url: z.string() })),
});

const health = Health.parse(await (await fetch(`${env.FLEET_PUBLIC_URL}/healthz`)).json());
const elves: Array<
  z.infer<typeof Card> & {
    label: string;
    up: boolean;
    url: string;
    base: string;
    path: string;
    inputs: string[];
  }
> = [];
for (const e of health.elves) {
  const card = Card.parse(await (await fetch(e.url)).json());
  const inputs = INPUTS[card.service];
  if (!inputs) throw new Error(`no load-test inputs for ${card.service}`);
  elves.push({ ...e, ...card, base: e.url, path: `/${card.service}`, inputs });
}
if (elves.length === 0) throw new Error("fleet has no elves");

const attempt = (i: number) => {
  const e = elves[i % elves.length] as (typeof elves)[number];
  const q = e.inputs[Math.floor(i / elves.length) % e.inputs.length] as string;
  return {
    i,
    elf: e.name,
    url: `${e.base}${e.path}?${q}`,
    maxAmount: toAtomic(e.priceUsdc, 6) * 2n,
  };
};
const dearest = elves.reduce(
  (m, e) => (toAtomic(e.priceUsdc, 6) * 2n > m ? toAtomic(e.priceUsdc, 6) * 2n : m),
  0n,
);
const worstCase = dearest * BigInt(env.LOAD_CALLS);
const cap = toAtomic(env.LOAD_MAX_SPEND_USDC, 6);
console.log(
  `${env.LOAD_CALLS} paid calls (at most ${env.LOAD_MAX_ATTEMPTS} attempts) over ${elves.length} elves; spend cap ${env.LOAD_MAX_SPEND_USDC} USDC enforced per call (all at the dearest price would be ${Number(worstCase) / 1e6})`,
);

const signer = hederaSigner(env.BUYER_ACCOUNT_ID, env.BUYER_PRIVATE_KEY, {
  keyType: env.BUYER_KEY_TYPE,
  network: env.HEDERA_NETWORK,
});
type Outcome = {
  i: number;
  elf: string;
  url: string;
  status: number;
  hederaTxId: string | null;
  receiptMatches: boolean;
  ms: number;
  error?: string;
};
const outcomes: Outcome[] = [];
const startedAt = new Date().toISOString();
// Only lines written during this run are judged; earlier history is reported separately.
const lastSeq = async () => {
  const r = await fetch(
    `${env.HEDERA_MIRROR_URL}/api/v1/topics/${env.NON_LEDGER_TOPIC_ID}/messages?order=desc&limit=1`,
  );
  const j = (await r.json()) as { messages: Array<{ sequence_number: number }> };
  return j.messages[0]?.sequence_number ?? 0;
};
const startSeq = await lastSeq();
let next = 0;
let paid = 0;
let inFlight = 0;
/** Upper bound of what has been or may be paid: each attempt counts at its 2x price cap until it fails unpaid. */
let committed = 0n;
let capped = false;
await Promise.all(
  Array.from({ length: env.LOAD_CONCURRENCY }, async () => {
    for (;;) {
      if (paid + inFlight >= env.LOAD_CALLS || next >= env.LOAD_MAX_ATTEMPTS) return;
      const p = attempt(next);
      if (committed + p.maxAmount > cap) {
        capped = true;
        return;
      }
      next += 1;
      committed += p.maxAmount;
      inFlight += 1;
      const t0 = Date.now();
      try {
        const r = await callElf({
          url: p.url,
          signer,
          maxAmount: p.maxAmount,
          network: env.HEDERA_NETWORK,
        });
        outcomes.push({
          i: p.i,
          elf: p.elf,
          url: p.url,
          status: r.status,
          hederaTxId: r.hederaTxId,
          receiptMatches: r.receiptMatches,
          ms: Date.now() - t0,
        });
        if (r.hederaTxId) paid += 1;
        else committed -= p.maxAmount;
      } catch (err) {
        outcomes.push({
          i: p.i,
          elf: p.elf,
          url: p.url,
          status: 0,
          hederaTxId: null,
          receiptMatches: false,
          ms: Date.now() - t0,
          error: String(err),
        });
        committed -= p.maxAmount; // no settlement header seen; reconcile still checks the chain
      }
      inFlight -= 1;
      if (outcomes.length % 20 === 0)
        console.log(`${outcomes.length} attempts, ${paid}/${env.LOAD_CALLS} paid`);
    }
  }),
);
outcomes.sort((a, b) => a.i - b.i);
const settled = outcomes.filter((o) => o.hederaTxId);
console.log(
  `calls: ${outcomes.length}, 200 OK: ${outcomes.filter((o) => o.status === 200).length}, settled: ${settled.length}`,
);

// Every settled payment must appear as exactly one matched REVENUE line. Lines land
// asynchronously (journaled queue), so poll until all are in or the deadline passes.
const source = new MirrorLedgerSource(env.HEDERA_MIRROR_URL);
const fleet = loadFleet(env.FLEET_PATH);
const deadline = Date.now() + 10 * 60_000;
let check: {
  lost: string[];
  doubled: string[];
  badLines: number;
  runLines: number;
  runMatched: number;
  report: Awaited<ReturnType<typeof reconcile>>;
};
for (;;) {
  const report = await reconcile({
    source,
    topicId: env.NON_LEDGER_TOPIC_ID,
    network: env.HEDERA_NETWORK,
    fleet,
  });
  const claims = new Map<string, { ok: number; dup: number }>();
  for (const r of report.results) {
    if (r.type !== "REVENUE" || !r.hederaTxId) continue;
    const c = claims.get(r.hederaTxId) ?? { ok: 0, dup: 0 };
    if (r.ok) c.ok += 1;
    else if (/already claimed/.test(r.reason)) c.dup += 1;
    claims.set(r.hederaTxId, c);
  }
  const ours = new Set(settled.map((o) => o.hederaTxId as string));
  const lost = [...ours].filter((t) => !claims.get(t)?.ok);
  const doubled = [...ours].filter((t) => (claims.get(t)?.ok ?? 0) + (claims.get(t)?.dup ?? 0) > 1);
  const run = report.results.filter((r) => r.seq > startSeq);
  const runMatched = run.filter((r) => r.ok).length;
  check = {
    lost,
    doubled,
    badLines: run.length - runMatched,
    runLines: run.length,
    runMatched,
    report,
  };
  console.log(
    `reconcile: this run ${runMatched}/${run.length} lines (topic ${report.matched}/${report.lines}); lost ${lost.length}, doubled ${doubled.length}`,
  );
  if (lost.length === 0 || Date.now() > deadline) break;
  await new Promise((r) => setTimeout(r, 15_000));
}

const pass =
  settled.length >= env.LOAD_CALLS &&
  settled.every((o) => o.status === 200 && o.receiptMatches) &&
  check.lost.length === 0 &&
  check.doubled.length === 0 &&
  check.badLines === 0;
mkdirSync(env.EVIDENCE_DIR, { recursive: true });
const file = `${env.EVIDENCE_DIR}/phase2-load-test-${startedAt.replace(/[:.]/g, "-")}.json`;
writeFileSync(
  file,
  `${JSON.stringify(
    {
      startedAt,
      finishedAt: new Date().toISOString(),
      targetPaidCalls: env.LOAD_CALLS,
      attempts: outcomes.length,
      unpaidFailures: outcomes.length - settled.length,
      stoppedAtSpendCap: capped,
      concurrency: env.LOAD_CONCURRENCY,
      buyer: env.BUYER_ACCOUNT_ID,
      ledgerTopic: env.NON_LEDGER_TOPIC_ID,
      settled: settled.length,
      lost: check.lost,
      doubled: check.doubled,
      ledgerFromSeq: startSeq + 1,
      runLedgerLines: check.runLines,
      runLedgerMatched: check.runMatched,
      topicLedgerLines: check.report.lines,
      topicLedgerMatched: check.report.matched,
      topicUnmatched: check.report.results.filter((r) => !r.ok),
      pass,
      outcomes,
    },
    null,
    2,
  )}\n`,
);
console.log(`${pass ? "PASS" : "FAIL"}; evidence in ${file}`);
process.exit(pass ? 0 : 1);
