import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Client } from "@hiero-ledger/sdk";
import {
  type CostMessage,
  canonicalJson,
  type LedgerMessage,
  type RevenueMessage,
  signLedgerMessage,
} from "@non/shared";
import type { LocalAccount } from "viem/accounts";
import { submitTopicMessage } from "./hedera.js";

type Unsigned<T> = Omit<T, "sig">;

/**
 * Signs REVENUE / COST lines with the elf key and submits them to `non.ledger`.
 * A line that fails to reach HCS is appended to a local journal and retried, so a settled payment
 * is never silently missing from the ledger (reconcile would flag the gap either way).
 */
export class LedgerWriter {
  private readonly queue: LedgerMessage[] = [];
  private draining = false;

  constructor(
    private readonly deps: {
      client: Client;
      topicId: string;
      account: LocalAccount;
      journalPath: string;
      log: (event: string, data: Record<string, unknown>) => void;
    },
  ) {
    mkdirSync(dirname(deps.journalPath), { recursive: true });
  }

  async write(line: Unsigned<RevenueMessage> | Unsigned<CostMessage>): Promise<LedgerMessage> {
    const signed = (await signLedgerMessage(line, this.deps.account)) as LedgerMessage;
    appendFileSync(this.deps.journalPath, `${canonicalJson({ state: "signed", line: signed })}\n`);
    this.queue.push(signed);
    void this.drain();
    return signed;
  }

  /** Resolves when every queued line has been submitted (used by tests and graceful shutdown). */
  async flush(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.queue.length > 0 || this.draining) {
      if (Date.now() > deadline)
        throw new Error(`ledger flush timed out, ${this.queue.length} pending`);
      await new Promise((r) => setTimeout(r, 200));
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      let attempt = 0;
      while (this.queue.length > 0) {
        const line = this.queue[0] as LedgerMessage;
        try {
          const r = await submitTopicMessage(
            this.deps.client,
            this.deps.topicId,
            canonicalJson(line),
          );
          appendFileSync(
            this.deps.journalPath,
            `${canonicalJson({ state: "submitted", txId: line.hederaTxId ?? line.txHash ?? null, hcsTxId: r.txId, seq: r.sequenceNumber })}\n`,
          );
          this.deps.log("ledger.submitted", {
            type: line.type,
            seq: r.sequenceNumber,
            hcsTxId: r.txId,
          });
          this.queue.shift();
          attempt = 0;
        } catch (err) {
          attempt += 1;
          this.deps.log("ledger.retry", { attempt, error: String(err) });
          await new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** attempt)));
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
