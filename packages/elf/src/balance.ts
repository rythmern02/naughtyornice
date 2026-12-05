import { z } from "zod";
import type { Mirror } from "./mirror.js";

const TokenRel = z.object({
  tokens: z.array(z.object({ token_id: z.string(), balance: z.union([z.number(), z.string()]) })),
});

export type Mode = "normal" | "low-balance" | "stopped";

/**
 * The elf's working capital in USDC (atomic), read from Mirror Node and refreshed on a timer and
 * after every settlement. Mode follows the PRD runtime rules: below `lowAtomic` the elf uses its
 * cheapest model and buys no optional inputs; at zero it stops serving.
 */
export class BalanceMonitor {
  private atomic: bigint | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      mirror: Mirror;
      accountId: string;
      tokenId: string;
      lowAtomic: bigint;
      intervalMs?: number;
      log: (event: string, data: Record<string, unknown>) => void;
    },
  ) {}

  async refresh(): Promise<bigint> {
    const r = await this.deps.mirror.get(
      `/api/v1/accounts/${this.deps.accountId}/tokens?token.id=${this.deps.tokenId}`,
      TokenRel,
    );
    const next = BigInt(r.tokens[0]?.balance ?? 0);
    const before = this.atomic === null ? null : this.modeFor(this.atomic);
    this.atomic = next;
    const after = this.modeFor(next);
    if (before !== after)
      this.deps.log("balance.mode", { mode: after, usdcAtomic: next.toString() });
    return next;
  }

  start(): void {
    const tick = () =>
      this.refresh().catch((err) =>
        this.deps.log("balance.refresh_failed", { error: String(err) }),
      );
    void tick();
    this.timer = setInterval(tick, this.deps.intervalMs ?? 15_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Last known balance; null until the first read. */
  get balance(): bigint | null {
    return this.atomic;
  }

  /** Unknown balance counts as normal: Mirror being slow must not stop a funded elf. */
  get mode(): Mode {
    return this.atomic === null ? "normal" : this.modeFor(this.atomic);
  }

  modeFor(atomic: bigint): Mode {
    if (atomic <= 0n) return "stopped";
    if (atomic < this.deps.lowAtomic) return "low-balance";
    return "normal";
  }
}
