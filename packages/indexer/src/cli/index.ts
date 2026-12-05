import { HEDERA_MAINNET, HEDERA_TESTNET, HederaEntityId } from "@non/shared";
import pg from "pg";
import { z } from "zod";
import { loadFleetRows } from "../fleet.js";
import { MirrorLedgerSource } from "../mirror-source.js";
import { CachedSource, checkDecisions, migrate, reconcileLedger, syncTopic } from "../store.js";

/**
 * Indexer: HCS (non.ledger + every elf's decisions topic) and Mirror Node into Postgres,
 * then reconciliation flags. Runs once, or every INDEX_INTERVAL_SECONDS when set.
 */
const Env = z.object({
  DATABASE_URL: z.string().min(1),
  HEDERA_NETWORK: z.enum([HEDERA_TESTNET, HEDERA_MAINNET]),
  HEDERA_MIRROR_URL: z.url(),
  NON_LEDGER_TOPIC_ID: HederaEntityId,
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  INDEX_INTERVAL_SECONDS: z.coerce.number().int().positive().optional(),
  PGSSL: z.enum(["require", "off"]).default("off"),
});
const env = Env.parse(process.env);
const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  ssl: env.PGSSL === "require" ? { rejectUnauthorized: false } : undefined,
});
const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), svc: "indexer", event, ...data }));

async function once() {
  const rows = loadFleetRows(env.FLEET_PATH);
  const fleet = rows.map((r) => ({ name: r.name, hederaAccountId: r.hederaAccountId }));
  const mirror = new MirrorLedgerSource(env.HEDERA_MIRROR_URL);
  const source = new CachedSource(pool, mirror);
  const added = await syncTopic(pool, mirror, env.NON_LEDGER_TOPIC_ID);
  const report = await reconcileLedger({
    sql: pool,
    source,
    topicId: env.NON_LEDGER_TOPIC_ID,
    network: env.HEDERA_NETWORK,
    fleet,
  });
  log("ledger", {
    topic: env.NON_LEDGER_TOPIC_ID,
    added,
    lines: report.lines,
    matched: report.matched,
  });
  for (const r of rows) {
    if (!r.decisionsTopicId) continue;
    const a = await syncTopic(pool, mirror, r.decisionsTopicId);
    const d = await checkDecisions({
      sql: pool,
      source,
      topicId: r.decisionsTopicId,
      ledgerTopicId: env.NON_LEDGER_TOPIC_ID,
      elf: { name: r.name, hederaAccountId: r.hederaAccountId },
    });
    log("decisions", { elf: r.name, topic: r.decisionsTopicId, added: a, ...d });
  }
  return report;
}

await migrate(pool);
if (!env.INDEX_INTERVAL_SECONDS) {
  const report = await once();
  await pool.end();
  process.exit(report.lines > 0 && report.matched === report.lines ? 0 : 1);
}
for (;;) {
  await once().catch((err) => log("error", { error: String(err) }));
  await new Promise((r) => setTimeout(r, (env.INDEX_INTERVAL_SECONDS ?? 60) * 1000));
}
