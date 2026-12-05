import { existsSync, readFileSync } from "node:fs";
import type { SpendLedger } from "@non/policy";
import { LedgerMessage, toAtomic } from "@non/shared";
import { HBAR_ASSET } from "./hedera.js";

/**
 * Rebuild this epoch's spend from the journal of COST lines this elf signed, so a restart cannot
 * reset the per-epoch cap. (The journal is local; on a fresh disk the cap starts from zero.)
 */
export function restoreSpend(
  ledger: SpendLedger,
  journalPath: string,
  epoch: number,
  network: string,
  usdcTokenId: string,
) {
  if (!existsSync(journalPath)) return 0;
  let n = 0;
  for (const raw of readFileSync(journalPath, "utf8").split("\n")) {
    if (!raw) continue;
    try {
      const e = JSON.parse(raw) as { state: string; msg?: unknown };
      if (e.state !== "signed") continue;
      const line = LedgerMessage.parse(e.msg);
      if (line.type !== "COST" || line.epoch !== epoch) continue;
      const token = line.token === "HBAR" ? HBAR_ASSET : usdcTokenId;
      const decimals = line.token === "HBAR" ? 8 : 6;
      ledger.reserve({
        network,
        token,
        amount: toAtomic(line.amount, decimals),
        payTo: line.counterparty,
        epoch,
      });
      n += 1;
    } catch {
      // torn or foreign line: ignore
    }
  }
  return n;
}
