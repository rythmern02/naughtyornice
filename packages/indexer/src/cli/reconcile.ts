import { mkdirSync, writeFileSync } from "node:fs";
import { HEDERA_MAINNET, HEDERA_TESTNET, HederaEntityId } from "@non/shared";
import { z } from "zod";
import { SepoliaCheckoutSource } from "../checkout-source.js";
import { loadFleet } from "../fleet.js";
import { MirrorLedgerSource } from "../mirror-source.js";
import { reconcile } from "../reconcile.js";

const Env = z.object({
  HEDERA_NETWORK: z.enum([HEDERA_TESTNET, HEDERA_MAINNET]),
  HEDERA_MIRROR_URL: z.url(),
  NON_LEDGER_TOPIC_ID: HederaEntityId,
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  EVIDENCE_DIR: z.string().optional(),
  /** Sepolia checkout revenue; without these, Sepolia lines are reported unmatched. */
  SEPOLIA_RPC_URL: z.url().optional(),
  ELF_CHECKOUT_ADDRESS: z.string().optional(),
  SEPOLIA_USDC_ADDRESS: z.string().default("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
});

const env = Env.parse(process.env);
const report = await reconcile({
  source: new MirrorLedgerSource(env.HEDERA_MIRROR_URL),
  topicId: env.NON_LEDGER_TOPIC_ID,
  network: env.HEDERA_NETWORK,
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
// A line rejected because another line already claimed its transaction is a correct rejection:
// the money is counted once, by the earlier line. Anything else unmatched fails the check.
const failed = report.results.filter((r) => !r.ok);
const duplicates = failed.filter((r) => !r.ok && /already claimed/.test(r.reason));
const other = failed.length - duplicates.length;
if (duplicates.length > 0)
  console.log(
    `${duplicates.length} duplicate claim(s) rejected, counted once: ${duplicates.map((d) => `#${d.seq}`).join(", ")}`,
  );
console.log(
  other === 0 ? "ledger OK: no line unaccounted for" : `ledger FAIL: ${other} unmatched line(s)`,
);
process.exit(report.lines > 0 && other === 0 ? 0 : 1);
