import type { PaymentIntent, PolicyConfig, SpendLedger } from "@non/policy";
import {
  type COST_CATEGORIES,
  canonicalHash,
  fromAtomic,
  type Service,
  TOKEN_DECIMALS,
} from "@non/shared";
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import type { ClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { type Hex, keccak256 } from "viem";
import type { z } from "zod";
import { HBAR_ASSET, normaliseTxId } from "./hedera.js";
import type { LedgerWriter } from "./ledger.js";
import { PolicyDenied } from "./policy-signer.js";
import type { Supplier } from "./suppliers.js";

export class SupplierError extends Error {}

export interface Purchase<T> {
  data: T;
  hederaTxId: string;
  amountAtomic: bigint;
  asset: string;
  requestHash: Hex;
  responseHash: Hex;
}

/**
 * Buys an input from a registered supplier over x402. The supplier's response is parsed against a
 * schema before anything reads it: bought data is typed input, never instructions.
 * Every settled purchase produces a signed COST line on non.ledger.
 */
export class Buyer {
  private readonly failures = new Map<string, number>();

  constructor(
    private readonly deps: {
      elf: string;
      usdcTokenId: string;
      policy: PolicyConfig;
      ledger: SpendLedger;
      /** Factory so each purchase gets a signer whose reservation callback is scoped to it. */
      signer: (onReserved: (i: PaymentIntent) => void) => ClientHederaSigner;
      writer: LedgerWriter;
      epoch: () => number;
      fetchImpl?: typeof fetch;
      log: (event: string, data: Record<string, unknown>) => void;
    },
  ) {}

  /** PRD: stop buying from a supplier after 2 failed deliveries. */
  isSuspended(supplierId: string): boolean {
    return (this.failures.get(supplierId) ?? 0) >= 2;
  }

  async buy<S extends z.ZodType>(
    supplier: Supplier,
    request: { query?: Record<string, string>; body?: unknown },
    schema: S,
    attribution: { category: (typeof COST_CATEGORIES)[number]; service: Service },
  ): Promise<Purchase<z.infer<S>>> {
    if (this.isSuspended(supplier.id)) throw new SupplierError(`${supplier.id} suspended`);
    const url = new URL(supplier.url);
    for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.set(k, v);
    const init: RequestInit = { method: supplier.method, headers: { accept: "application/json" } };
    if (request.body !== undefined) {
      init.body = JSON.stringify(request.body);
      init.headers = { ...init.headers, "content-type": "application/json" };
    }
    const requestHash = canonicalHash({
      method: supplier.method,
      url: url.toString(),
      body: request.body === undefined ? null : (request.body as never),
    });

    let reserved: PaymentIntent | null = null;
    const signer = this.deps.signer((i) => {
      reserved = i;
    });
    const client = new x402Client()
      .register(supplier.network as `${string}:${string}`, new ExactHederaScheme(signer))
      .setSpendControls(false) // our policy layer is stricter; see packages/policy
      .registerPolicy((_v, accepts) =>
        accepts.filter(
          (r) =>
            r.network === supplier.network &&
            r.payTo === supplier.payTo &&
            r.asset === supplier.asset &&
            BigInt(r.amount) <= BigInt(supplier.maxAmount),
        ),
      );
    const paidFetch = wrapFetchWithPayment(this.deps.fetchImpl ?? fetch, client);

    let res: Response;
    try {
      res = await paidFetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (err) {
      this.release(reserved);
      if (err instanceof PolicyDenied || (err as Error)?.cause instanceof PolicyDenied) throw err;
      this.fail(supplier.id, String(err));
      throw new SupplierError(`${supplier.id}: ${String(err)}`);
    }

    const settlementHeader =
      res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
    if (!res.ok || !settlementHeader || !reserved) {
      this.release(reserved);
      this.fail(
        supplier.id,
        `HTTP ${res.status}${settlementHeader ? "" : ", no settlement header"}`,
      );
      throw new SupplierError(`${supplier.id}: HTTP ${res.status}`);
    }
    const settlement = decodePaymentResponseHeader(settlementHeader);
    if (!settlement.success || !settlement.transaction) {
      this.release(reserved);
      this.fail(supplier.id, `settlement failed: ${settlement.errorReason ?? "unknown"}`);
      throw new SupplierError(`${supplier.id}: settlement failed`);
    }

    // Money has moved: from here on we must write the COST line whatever the body looks like.
    const bytes = new Uint8Array(await res.arrayBuffer());
    const responseHash = keccak256(bytes);
    const intent = reserved as PaymentIntent;
    const hederaTxId = normaliseTxId(settlement.transaction);
    const isHbar = intent.token === HBAR_ASSET;
    if (!isHbar && intent.token !== this.deps.usdcTokenId) {
      throw new Error(`unexpected asset ${intent.token} passed policy`);
    }
    const token = isHbar ? "HBAR" : "USDC";
    await this.deps.writer.write({
      v: 1,
      type: "COST",
      elf: this.deps.elf,
      epoch: intent.epoch,
      counterparty: intent.payTo,
      amount: fromAtomic(intent.amount, TOKEN_DECIMALS[token]),
      token,
      hederaTxId,
      category: attribution.category,
      service: attribution.service,
      requestHash,
      responseHash,
    });
    this.deps.log("buy.settled", {
      supplier: supplier.id,
      hederaTxId,
      amount: intent.amount.toString(),
    });

    let parsed: z.infer<S>;
    try {
      parsed = schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    } catch (err) {
      this.fail(supplier.id, `bad response: ${String(err)}`);
      throw new SupplierError(`${supplier.id}: response failed schema`);
    }
    this.failures.delete(supplier.id);
    return {
      data: parsed,
      hederaTxId,
      amountAtomic: intent.amount,
      asset: intent.token,
      requestHash,
      responseHash,
    };
  }

  private release(intent: PaymentIntent | null) {
    if (intent) this.deps.ledger.release(intent);
  }

  private fail(id: string, reason: string) {
    this.failures.set(id, (this.failures.get(id) ?? 0) + 1);
    this.deps.log("buy.failed", { supplier: id, reason, failures: this.failures.get(id) });
  }
}
