import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Client } from "@hiero-ledger/sdk";
import {
  type CostMessage,
  canonicalHash,
  canonicalJson,
  type DecisionMessage,
  type LedgerMessage,
  type RevenueMessage,
  signDecision,
  signLedgerMessage,
} from "@non/shared";
import type { LocalAccount } from "viem/accounts";
import { submitTopicMessage } from "./hedera.js";

type Unsigned<T> = Omit<T, "sig">;
type Log = (event: string, data: Record<string, unknown>) => void;

/**
 * Signed messages to one HCS topic, delivered at least once.
 * Every message is journaled (`signed`) before submission and marked (`submitted`) after consensus.
 * On start, journaled messages without a `submitted` mark are re-queued, so a crash between a
 * settled payment and its HCS line never loses the line. Re-submission after a crash that happened
 * between consensus and the `submitted` mark can duplicate a line; reconcile flags such duplicates
 * (same elf, type and transaction) rather than counting them twice.
 */
export class HcsWriter<M extends object> {
  private readonly queue: Array<{ key: string; msg: M }> = [];
  private draining = false;

  constructor(
    private readonly deps: {
      client: Client;
      topicId: string;
      journalPath: string;
      label: string;
      log: Log;
      /** Injected in tests; defaults to a real HCS submit with consensus receipt. */
      submit?: (message: string) => Promise<{ txId: string; sequenceNumber: string }>;
    },
  ) {
    mkdirSync(dirname(deps.journalPath), { recursive: true });
    this.replay();
  }

  get pending(): number {
    return this.queue.length;
  }

  enqueue(msg: M): void {
    const key = canonicalHash(msg as never);
    appendFileSync(
      this.deps.journalPath,
      `${canonicalJson({ state: "signed", key, msg: msg as never })}\n`,
    );
    this.queue.push({ key, msg });
    void this.drain();
  }

  async flush(timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.queue.length > 0 || this.draining) {
      if (Date.now() > deadline)
        throw new Error(`${this.deps.label} flush timed out, ${this.queue.length} pending`);
      await new Promise((r) => setTimeout(r, 200));
      void this.drain();
    }
  }

  private replay() {
    if (!existsSync(this.deps.journalPath)) return;
    const signed = new Map<string, M>();
    const done = new Set<string>();
    for (const raw of readFileSync(this.deps.journalPath, "utf8").split("\n")) {
      if (!raw) continue;
      try {
        const e = JSON.parse(raw) as { state: string; key: string; msg?: M };
        if (e.state === "signed" && e.msg) signed.set(e.key, e.msg);
        if (e.state === "submitted") done.add(e.key);
      } catch {
        // a torn last line from a crash mid-write: the message it held was never submitted
        // and its "signed" entry is unreadable, so it cannot be replayed; reconcile shows the gap
      }
    }
    for (const [key, msg] of signed) if (!done.has(key)) this.queue.push({ key, msg });
    if (this.queue.length > 0) {
      this.deps.log(`${this.deps.label}.replay`, { pending: this.queue.length });
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      let attempt = 0;
      while (this.queue.length > 0) {
        const { key, msg } = this.queue[0] as { key: string; msg: M };
        try {
          const body = canonicalJson(msg as never);
          const r = this.deps.submit
            ? await this.deps.submit(body)
            : await submitTopicMessage(this.deps.client, this.deps.topicId, body);
          appendFileSync(
            this.deps.journalPath,
            `${canonicalJson({ state: "submitted", key, hcsTxId: r.txId, seq: r.sequenceNumber })}\n`,
          );
          this.deps.log(`${this.deps.label}.submitted`, { seq: r.sequenceNumber, hcsTxId: r.txId });
          this.queue.shift();
          attempt = 0;
        } catch (err) {
          attempt += 1;
          this.deps.log(`${this.deps.label}.retry`, { attempt, error: String(err) });
          await new Promise((r) => setTimeout(r, Math.min(30_000, 500 * 2 ** attempt)));
        }
      }
    } finally {
      this.draining = false;
    }
  }
}

/** REVENUE / COST lines on `non.ledger`, signed with the elf key. */
export class LedgerWriter {
  private readonly hcs: HcsWriter<LedgerMessage>;

  constructor(deps: {
    client: Client;
    topicId: string;
    account: LocalAccount;
    journalPath: string;
    log: Log;
  }) {
    this.account = deps.account;
    this.hcs = new HcsWriter({ ...deps, label: "ledger" });
  }

  private readonly account: LocalAccount;

  /** Called with every signed line (the post-quantum attestor listens here). */
  onWritten: ((line: LedgerMessage) => void) | null = null;

  async write(line: Unsigned<RevenueMessage> | Unsigned<CostMessage>): Promise<LedgerMessage> {
    const signed = (await signLedgerMessage(line, this.account)) as LedgerMessage;
    this.hcs.enqueue(signed);
    this.onWritten?.(signed);
    return signed;
  }

  get pending(): number {
    return this.hcs.pending;
  }

  flush(timeoutMs?: number) {
    return this.hcs.flush(timeoutMs);
  }
}

/** One DECISION line per paid call on `non.decisions.<elf>`. */
export class DecisionWriter {
  private readonly hcs: HcsWriter<DecisionMessage>;
  private readonly account: LocalAccount;

  constructor(deps: {
    client: Client;
    topicId: string;
    account: LocalAccount;
    journalPath: string;
    log: Log;
  }) {
    this.account = deps.account;
    this.hcs = new HcsWriter({ ...deps, label: "decision" });
  }

  async write(d: Unsigned<DecisionMessage>): Promise<DecisionMessage> {
    const signed = await signDecision(d, this.account);
    this.hcs.enqueue(signed);
    return signed;
  }

  flush(timeoutMs?: number) {
    return this.hcs.flush(timeoutMs);
  }
}
