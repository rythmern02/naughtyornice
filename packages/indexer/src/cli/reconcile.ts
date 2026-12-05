import { mkdirSync, writeFileSync } from "node:fs";
import { HEDERA_MAINNET, HEDERA_TESTNET, HederaEntityId } from "@non/shared";
import { z } from "zod";
import { loadFleet } from "../fleet.js";
import { MirrorLedgerSource } from "../mirror-source.js";
import { reconcile } from "../reconcile.js";

const Env = z.object({
  HEDERA_NETWORK: z.enum([HEDERA_TESTNET, HEDERA_MAINNET]),
  HEDERA_MIRROR_URL: z.url(),
  NON_LEDGER_TOPIC_ID: HederaEntityId,
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  EVIDENCE_DIR: z.string().optional(),
});

const env = Env.parse(process.env);
const report = await reconcile({
  source: new MirrorLedgerSource(env.HEDERA_MIRROR_URL),
  topicId: env.NON_LEDGER_TOPIC_ID,
  network: env.HEDERA_NETWORK,
  fleet: loadFleet(env.FLEET_PATH),
});

for (const r of report.results) {
  console.log(
    r.ok
      ? `#${r.seq} OK   ${r.type.padEnd(7)} ${r.elf} ${r.amount} ${r.token} ${r.hederaTxId}`
      : `#${r.seq} FAIL ${r.type ?? "?"} ${r.elf ?? "?"} ${r.reason}`,
  );
}
const pct = `${Math.floor(report.matchedBp / 100)}.${String(report.matchedBp % 100).padStart(2, "0")}%`;
console.log(`\n${report.matched}/${report.lines} lines matched (${pct}) on ${report.topicId}`);
if (env.EVIDENCE_DIR) {
  mkdirSync(env.EVIDENCE_DIR, { recursive: true });
  const file = `${env.EVIDENCE_DIR}/reconcile-${report.topicId}-${report.checkedAt.replace(/[:.]/g, "-")}.json`;
  writeFileSync(
    file,
    `${JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`,
  );
  console.log(`report written to ${file}`);
}
process.exit(report.lines > 0 && report.matched === report.lines ? 0 : 1);
