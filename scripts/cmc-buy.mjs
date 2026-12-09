#!/usr/bin/env node
// Buys from elves running with CoinMarketCap data, over real x402 on Hedera testnet, and saves each
// paid response to evidence/cmc/paid/. news-to-signal calls carry the CMC price at the call, so they
// go to evidence/cmc/signals.jsonl for Santa to grade 7 days on (scripts/cmc-showcase.mjs).
//
//   node --env-file=.env scripts/cmc-buy.mjs [fleet-url]
//
// The buyer is the builder's own testnet account, which fleet/judge.json excludes from revenue:
// these are evidence calls, not outside sales.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { callElf, hederaSigner } = await import(join(root, "packages/client/dist/index.js"));
const { gradableFrom } = await import(join(root, "packages/judge/dist/cmc-grade.js"));

const base = process.argv[2] ?? "http://localhost:8500";
const network = process.env.HEDERA_NETWORK ?? "hedera:testnet";
const signer = hederaSigner(process.env.BUYER_ACCOUNT_ID, process.env.BUYER_PRIVATE_KEY, {
  keyType: process.env.BUYER_KEY_TYPE ?? "ecdsa",
  network,
});
const calls = (
  process.argv[3] ??
  "tinsel:token-brief?token=HBAR,tinsel:token-brief?token=SAUCE,tinsel:token-brief?token=BTC,mistle:news-to-signal?topic=HBAR,mistle:news-to-signal?topic=BTC"
)
  .split(",")
  .map((c) => c.split(/:(.*)/s).slice(0, 2));
const dir = join(root, "evidence/cmc/paid");
mkdirSync(dir, { recursive: true });
for (const [elf, path] of calls) {
  const url = `${base}/elves/${elf}/${path}`;
  const t = Date.now();
  const r = await callElf({ url, signer, maxAmount: 100_000n, network });
  const ms = Date.now() - t;
  const file = `${elf}-${path.replace(/[?=]/g, "-")}.json`;
  writeFileSync(
    join(dir, file),
    `${JSON.stringify({ url: url.replace(base, "<fleet>"), at: new Date(t).toISOString(), ms, ...r }, null, 2)}\n`,
  );
  const g = r.status === 200 ? gradableFrom(`${elf}.elves.naughtyornice.eth`, r.data) : null;
  if (g) appendFileSync(join(root, "evidence/cmc/signals.jsonl"), `${JSON.stringify(g)}\n`);
  console.log(
    `${elf} ${path}: ${r.status} receipt ${r.receiptMatches} tx ${r.hederaTxId ?? "-"} ${ms}ms${g ? " (signal saved for grading)" : ""}`,
  );
}
