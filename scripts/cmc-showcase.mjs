#!/usr/bin/env node
// CoinMarketCap showcase: runs the elves' real service code on live CMC data, grades calls the way
// Santa does, and writes evidence/cmc/showcase.json (read by /cmc) plus every raw CMC exchange,
// with the key left out, to evidence/cmc/exchanges/.
//
//   pnpm build && node --env-file=.env scripts/cmc-showcase.mjs
//
// No USDC is spent: the run has no inference supplier and CMC replaces the paid price input.
// Set CMC_DNS_SERVER=1.1.1.1 if your resolver blocks pro-api.coinmarketcap.com.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { CmcClient, CMC_ENDPOINTS, CMC_ID_HBAR } = await import(
  join(root, "packages/shared/dist/index.js")
);
const { Job } = await import(join(root, "packages/elf/dist/services/types.js"));
const { tokenBrief } = await import(join(root, "packages/elf/dist/services/token-brief.js"));
const { marketContext, agreement } = await import(
  join(root, "packages/elf/dist/services/market.js")
);
const { Mirror } = await import(join(root, "packages/elf/dist/mirror.js"));
const { gradeWithCmc, scorecard } = await import(
  join(root, "packages/judge/dist/cmc-grade.js")
);

const exchanges = [];
const cmc = CmcClient.fromEnv(process.env, { onExchange: (x) => exchanges.push(x) });
if (!cmc) {
  console.error("CMC_API_KEY is not set");
  process.exit(1);
}
const key = process.env.CMC_API_KEY;
const now = () => new Date();
// mainnet mirror: SAUCE (0.0.731861) is a mainnet token, and mirror reads are free
const mirror = new Mirror("https://mainnet-public.mirrornode.hedera.com");
const noBuyer = {
  isSuspended: () => false,
  buy: async () => {
    throw new Error("showcase buys nothing");
  },
};
const job = (service) =>
  new Job({
    service,
    mode: "normal",
    buyer: noBuyer,
    mirror,
    cmc,
    model: null,
    inferenceSupplier: null,
    supplierFor: () => null,
    now,
    fetchImpl: fetch,
  });

const fleet = JSON.parse(readFileSync(join(root, "fleet/elves.json"), "utf8"));
const genome = (label) =>
  JSON.parse(readFileSync(join(root, `fleet/genomes/${label}.json`), "utf8"));
const verdictFiles = readdirSync(join(root, "evidence/verdicts")).filter((f) =>
  /^epoch-\d+\.json$/.test(f),
);
const latest = verdictFiles
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
  .at(-1);
const verdict = JSON.parse(readFileSync(join(root, "evidence/verdicts", latest), "utf8")).verdict;
const santaOn = (label) => verdict.elves.find((e) => e.elf.startsWith(`${label}.`)) ?? null;
const sellers = (service) =>
  (fleet.elves ?? fleet)
    .map((e) => e.name.split(".")[0])
    .filter((l) => {
      try {
        return genome(l).service === service;
      } catch {
        return false;
      }
    })
    .map((l) => {
      const g = genome(l);
      const v = santaOn(l);
      return {
        elf: `${l}.elves.naughtyornice.eth`,
        priceUsdc: g.price_usdc,
        model: g.model,
        promptVariant: g.prompt_variant,
        paidPriceInputBefore: g.suppliers.includes("vouch-price") ? "0.003" : null,
        santa: v && {
          epoch: verdict.epoch,
          verdict: v.verdict,
          fitness: v.fitness,
          revenueExt: v.revenueExt,
          cost: v.cost,
          flags: v.flags,
        },
      };
    });

console.log("token briefs on live CMC data…");
const briefs = [];
for (const token of ["HBAR", "0.0.731861", "BTC", "ETH", "PEPE"]) {
  const b = await tokenBrief({ token }, job("token-brief"));
  b.notes.push("showcase run: no paid inference, so no model summary");
  briefs.push(b);
  console.log(
    ` ${token}: $${b.market?.priceUsd} rank ${b.market?.rank} flags ${[...b.riskFlags, ...(b.market?.flags ?? [])].join(",") || "none"}`,
  );
}

console.log("market context for news-to-signal…");
const contexts = [];
for (const topic of ["HBAR", "BTC"]) {
  const m = await marketContext(cmc, topic);
  contexts.push({
    topic,
    ...m,
    newsVsTrendIfYes: agreement("YES", m.momentum),
    newsVsTrendIfNo: agreement("NO", m.momentum),
  });
  console.log(` ${topic}: 7d ${m.change7dPct}% momentum ${m.momentum} F&G ${m.fearGreed?.value}`);
}

// Worked example of Santa's grader on real CMC history: a YES call on HBAR made exactly 7 days ago,
// priced then and now from /v2/cryptocurrency/quotes/historical. Labelled as an example, not an elf's call.
console.log("grading a worked example on CMC history…");
const weekAgo = new Date(Date.now() - 7 * 86_400_000 - 3_600_000);
const then = await cmc.priceAt(CMC_ID_HBAR, weekAgo);
const example = then
  ? await gradeWithCmc(
      cmc,
      ["YES", "NO"].map((lean) => ({
        elf: `example-${lean.toLowerCase()}`,
        topic: "HBAR",
        asOf: then.timestamp,
        lean,
        confidence: 0.7,
        cmcId: CMC_ID_HBAR,
        priceAtCallUsd: then.price,
      })),
      new Date(),
    )
  : [];
for (const g of example)
  console.log(
    ` ${g.lean} @ ${g.priceAtCallUsd} -> ${g.priceAtGradeUsd} (${g.movePct}%): ${g.outcome}, brier ${g.brier}`,
  );

// signals the elves actually sold, if any were saved by scripts/cmc-buy.mjs
let sold = [];
try {
  sold = readFileSync(join(root, "evidence/cmc/signals.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
} catch {}
const soldGrades = sold.length ? await gradeWithCmc(cmc, sold, new Date()) : [];

// paid calls the elves sold over x402 with CMC data (scripts/cmc-buy.mjs)
const paidDir = join(root, "evidence/cmc/paid");
let paid = [];
try {
  paid = readdirSync(paidDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: `evidence/cmc/paid/${f}`, ...JSON.parse(readFileSync(join(paidDir, f), "utf8")) }))
    .filter((r) => r.status === 200)
    .map((r) => {
      const d = r.data;
      const b = d.brief;
      const s = d.signal;
      return {
        file: r.file,
        elf: d.elf,
        service: d.service,
        request: r.url.replace("<fleet>", "").replace(/^https?:\/\/[^/]+/, ""),
        ranOn: r.url.startsWith("<fleet>") ? "local fleet" : new URL(r.url).host,
        at: r.at,
        hederaTxId: r.hederaTxId,
        receiptMatches: r.receiptMatches,
        ...(b && { token: b.token, price: b.price, market: b.market && { rank: b.market.rank, change24hPct: b.market.change24hPct, change7dPct: b.market.change7dPct, flags: b.market.flags }, riskFlags: b.riskFlags, summary: b.summary }),
        ...(s && { topic: s.topic, lean: s.lean, confidence: s.confidence, market: s.market, rationale: s.rationale, gradeAt: s.gradeAt }),
      };
    });
} catch {}

const sampleIdx = exchanges.findIndex((x) => x.endpoint === CMC_ENDPOINTS.quotesLatest && x.url.includes("id=4642"));
const sample = exchanges[sampleIdx];
const out = {
  generatedAt: new Date().toISOString(),
  endpoints: CMC_ENDPOINTS,
  credits: { calls: cmc.calls, used: cmc.creditsUsed },
  tokenBrief: { sellers: sellers("token-brief"), briefs },
  newsToSignal: { sellers: sellers("news-to-signal"), contexts },
  paid,
  evidenceSample: sample && {
    file: `evidence/cmc/exchanges/${String(sampleIdx + 1).padStart(2, "0")}-v2_cryptocurrency_quotes_latest.json`,
    request: `GET ${sample.url}\nX-CMC_PRO_API_KEY: <redacted>`,
    response: sample.body,
  },
  santa: {
    epoch: verdict.epoch,
    judgeVersion: verdict.judgeVersion,
    gradingExample: example,
    soldSignals: soldGrades,
    scorecard: scorecard(soldGrades),
  },
};
const dir = join(root, "evidence/cmc");
rmSync(join(dir, "exchanges"), { recursive: true, force: true });
mkdirSync(join(dir, "exchanges"), { recursive: true });
writeFileSync(join(dir, "showcase.json"), `${JSON.stringify(out, null, 2)}\n`);
for (const [i, x] of exchanges.entries()) {
  const n = `${String(i + 1).padStart(2, "0")}-${x.endpoint.replace(/^\//, "").replace(/\//g, "_")}`;
  const record = {
    request: {
      method: "GET",
      url: x.url,
      headers: { "X-CMC_PRO_API_KEY": "<redacted>", accept: "application/json" },
    },
    response: { httpStatus: x.httpStatus, at: x.at, body: x.body },
  };
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (text.includes(key)) throw new Error("refusing to write a file that contains the API key");
  writeFileSync(join(dir, "exchanges", `${n}.json`), text);
}
console.log(
  `wrote evidence/cmc/showcase.json and ${exchanges.length} exchanges; ${cmc.creditsUsed} credits used`,
);
