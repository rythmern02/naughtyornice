import {
  type LedgerMessage,
  makePqAttest,
  makePqKey,
  PqKeyMessage,
  type PqKeys,
  type PqMessage,
  pqKeyHash,
  pqLineHash,
} from "@non/shared";
import type { Hex } from "viem";

type Log = (event: string, data: Record<string, unknown>) => void;

/** Anything that queues a message for HCS with at-least-once delivery (HcsWriter). */
export interface PqSink {
  enqueue(msg: PqMessage): void;
  flush(timeoutMs?: number): Promise<void>;
}

/**
 * Post-quantum books for an elf whose genome says `crypto: "hybrid"` (docs/POST_QUANTUM.md).
 * On start it registers its ML-DSA-44 key on its own decisions topic, unless that key is already
 * there. Then it signs the hash of every ledger line it writes, in batches: when `batchSize`
 * lines are waiting, every `intervalMs`, and on shutdown. Each batch costs about four HCS chunks
 * of HBAR, which is the price of the gene.
 */
export class PqAttestor {
  private pending: Hex[] = [];
  private timer: NodeJS.Timeout | null = null;
  readonly keyHash: Hex;

  constructor(
    private readonly deps: {
      elf: string;
      keys: PqKeys;
      sink: PqSink;
      /** Bodies of the messages already on the elf's decisions topic (Mirror Node). */
      existing: () => Promise<string[]>;
      log: Log;
      batchSize?: number;
      intervalMs?: number;
    },
  ) {
    this.keyHash = pqKeyHash(deps.keys.publicKey);
  }

  async start(): Promise<void> {
    const pub = Buffer.from(this.deps.keys.publicKey).toString("base64");
    const registered = (await this.deps.existing()).some((body) => {
      try {
        const m = PqKeyMessage.safeParse(JSON.parse(body));
        return m.success && m.data.elf === this.deps.elf && m.data.pub === pub;
      } catch {
        return false;
      }
    });
    if (!registered) {
      this.deps.sink.enqueue(makePqKey(this.deps.elf, this.deps.keys));
      this.deps.log("pq.key.registering", { key: this.keyHash });
    } else this.deps.log("pq.key.registered", { key: this.keyHash });
    this.timer = setInterval(() => this.flush(), this.deps.intervalMs ?? 10 * 60_000);
    this.timer.unref();
  }

  /** Called with every signed ledger line this elf writes. */
  add(line: LedgerMessage): void {
    this.pending.push(pqLineHash(line as unknown as Record<string, unknown>));
    if (this.pending.length >= (this.deps.batchSize ?? 8)) this.flush();
  }

  /** Sign what is waiting (up to 32 lines per attestation). */
  flush(): void {
    while (this.pending.length > 0) {
      const lines = this.pending.splice(0, 32);
      this.deps.sink.enqueue(makePqAttest(this.deps.elf, lines, this.deps.keys));
      this.deps.log("pq.attest", { lines: lines.length });
    }
  }

  async stop(timeoutMs?: number): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.flush();
    await this.deps.sink.flush(timeoutMs);
  }
}
