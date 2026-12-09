import type { CmcClient, DecisionInput, Service } from "@non/shared";
import type { Request } from "express";
import { z } from "zod";
import type { Mode } from "../balance.js";
import { type Buyer, SupplierError } from "../buyer.js";
import type { Mirror } from "../mirror.js";
import type { ModelEntry } from "../models.js";
import { PolicyDenied } from "../policy-signer.js";
import type { Supplier } from "../suppliers.js";

/** One input a service may buy for a request. `optional` inputs are dropped in low-balance mode. */
export interface PlannedInput {
  supplier: Supplier;
  category: "input" | "inference";
  optional: boolean;
}

export interface ServiceDef<I> {
  name: Service;
  /** Route path under the elf's base path, e.g. "/token-brief". GET with query parameters. */
  path: string;
  /** Usage hint for the elf card, e.g. "?token=<HBAR|0.0.N>". */
  usage: string;
  description: string;
  parseInput(req: Request): { ok: true; input: I } | { ok: false; error: string };
  /** Inputs this request will buy, given the elf's suppliers. Pure: drives pricing before payment. */
  plan(input: I, env: PlanEnv): PlannedInput[];
  run(input: I, job: Job): Promise<Record<string, unknown>>;
}

export interface PlanEnv {
  /** The elf's genome suppliers, by what they provide. */
  supplier(provides: Supplier["provides"]): Supplier | null;
  /** Inference supplier for the current mode, or null if the genome has no model. */
  inference: Supplier | null;
  /** True when the elf has CoinMarketCap data, which replaces a paid price input. */
  cmc?: boolean;
}

export class RequiredInputUnavailable extends Error {}

/**
 * Everything a service may do while running one paid request. Every buy goes through the
 * policy-gated Buyer and is recorded for the decision trail; the service never signs anything.
 */
/** Below this much time left, a supplier call is not started. */
const MIN_CALL_MS = 4_000;

export class Job {
  readonly decisions: DecisionInput[] = [];
  modelUsed: string | null = null;

  constructor(
    readonly deps: {
      service: Service;
      mode: Exclude<Mode, "stopped">;
      buyer: Buyer;
      mirror: Mirror;
      /** CoinMarketCap market data (credits, not USDC); null when not configured. */
      cmc?: CmcClient | null;
      model: ModelEntry | null;
      inferenceSupplier: Supplier | null;
      supplierFor: (provides: Supplier["provides"]) => Supplier | null;
      now: () => Date;
      fetchImpl: typeof fetch;
      /** Epoch ms by which the job must finish (the response still has to settle and travel). */
      deadline?: number;
    },
  ) {}

  /** The elf's genome supplier for a kind of input, if any. */
  supplier(provides: Supplier["provides"]): Supplier | null {
    return this.deps.supplierFor(provides);
  }

  get mirror() {
    return this.deps.mirror;
  }
  get cmc(): CmcClient | null {
    return this.deps.cmc ?? null;
  }
  get now() {
    return this.deps.now();
  }
  get fetch() {
    return this.deps.fetchImpl;
  }

  /**
   * Buy from a supplier. Optional inputs are skipped in low-balance mode or when the supplier is
   * suspended; a required input that cannot be bought fails the job (the buyer is not charged).
   */
  async buy<S extends z.ZodType>(
    supplier: Supplier | null,
    request: { query?: Record<string, string>; body?: unknown },
    schema: S,
    opts: { optional: boolean; category?: "input" | "inference" },
  ): Promise<{ data: z.infer<S>; hederaTxId: string } | null> {
    if (!supplier) {
      if (opts.optional) return null;
      throw new RequiredInputUnavailable("no supplier registered for a required input");
    }
    const skip = (reason: DecisionInput["reason"]) => {
      this.decisions.push({ supplier: supplier.id, action: "skipped", reason });
      if (!opts.optional) throw new RequiredInputUnavailable(`${supplier.id} ${reason}`);
      return null;
    };
    if (opts.optional && this.deps.mode === "low-balance") return skip("low-balance");
    if (this.deps.buyer.isSuspended(supplier.id)) return skip("suspended");
    const left =
      this.deps.deadline === undefined ? undefined : this.deps.deadline - this.deps.now().getTime();
    if (left !== undefined && left < MIN_CALL_MS) return skip("deadline");
    try {
      const p = await this.deps.buyer.buy(supplier, request, schema, {
        category: opts.category ?? "input",
        service: this.deps.service,
        timeoutMs: left,
      });
      this.decisions.push({
        supplier: supplier.id,
        action: "bought",
        reason: opts.optional ? "optional" : "required",
        hederaTxId: p.hederaTxId,
      });
      return { data: p.data, hederaTxId: p.hederaTxId };
    } catch (err) {
      const reason =
        err instanceof PolicyDenied || (err as Error)?.cause instanceof PolicyDenied
          ? "policy-denied"
          : "supplier-error";
      this.decisions.push({ supplier: supplier.id, action: "failed", reason });
      if (!opts.optional)
        throw new RequiredInputUnavailable(`${supplier.id}: ${(err as Error).message}`);
      if (!(err instanceof SupplierError) && reason !== "policy-denied") throw err;
      return null;
    }
  }

  /** One chat completion from the mode's model. Model output is text placed in a typed field only. */
  async infer(
    system: string,
    user: string,
    opts: { optional: boolean; maxTokens?: number },
  ): Promise<{ text: string; hederaTxId: string } | null> {
    const model = this.deps.model;
    const r = await this.buy(
      this.deps.inferenceSupplier,
      {
        body: {
          model: model?.model,
          max_tokens: opts.maxTokens ?? 256,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
      },
      ChatCompletion,
      { optional: opts.optional, category: "inference" },
    );
    if (!r) return null;
    this.modelUsed = model?.model ?? null;
    return { text: plainText(r.data.choices[0]?.message.content ?? ""), hederaTxId: r.hederaTxId };
  }
}

export const ChatCompletion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(20_000) }) })).min(1),
});

/**
 * Models sometimes wrap prose in JSON or code fences. Unwrap a single string field if that is what
 * came back, strip fences, and cap length. Output stays inert text either way.
 */
export function plainText(raw: string, max = 1200): string {
  let t = raw
    .trim()
    .replace(/^```[a-z]*\n?/i, "")
    .replace(/\n?```$/, "")
    .trim();
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      const strings = Object.values(o).filter((v): v is string => typeof v === "string");
      if (strings.length > 0) t = strings.sort((a, b) => b.length - a.length)[0] as string;
    } catch {
      // not JSON after all: keep the text
    }
  }
  return t.slice(0, max);
}
