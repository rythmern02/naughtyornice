import {
  canonicalHash,
  fromAtomic,
  type Genome,
  genomeHash,
  HederaEntityId,
  toAtomic,
  USDC,
} from "@non/shared";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { keccak256 } from "viem";
import type { Buyer } from "./buyer.js";
import { normaliseTxId } from "./hedera.js";
import type { Inference } from "./inference.js";
import type { LedgerWriter } from "./ledger.js";
import type { Mirror } from "./mirror.js";
import { TokenBriefInput, tokenBrief, UnknownToken } from "./services/token-brief.js";
import type { Supplier } from "./suppliers.js";

export interface ElfServerDeps {
  name: string;
  network: "hedera:testnet" | "hedera:mainnet";
  accountId: string;
  genome: Genome;
  publicUrl: string;
  ledgerTopicId: string;
  facilitatorUrls: string[];
  mirror: Mirror;
  buyer: Buyer;
  writer: LedgerWriter;
  priceSupplier: Supplier | null;
  inference: (Inference & { maxCostAtomic: bigint }) | null;
  epoch: () => number;
  now: () => Date;
  log: (event: string, data: Record<string, unknown>) => void;
}

/** Hash of what the buyer asked for: method + path + sorted query. */
export function requestHashOf(req: Request): `0x${string}` {
  const url = new URL(req.originalUrl, "http://elf.local");
  const query = Object.fromEntries(
    [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return canonicalHash({ method: req.method, path: url.pathname, query });
}

/**
 * x402 v1 clients send the payment in `X-PAYMENT` and read `X-PAYMENT-RESPONSE`. The SDK server
 * reads only `PAYMENT-SIGNATURE`, so map the legacy header in and mirror the settlement header out.
 * Hedera's scheme is v2-only, so the payload itself must be v2 in either header.
 */
export function legacyHeaderShim(req: Request, res: Response, next: NextFunction) {
  const legacy = req.headers["x-payment"];
  if (legacy && !req.headers["payment-signature"]) req.headers["payment-signature"] = legacy;
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    if (name.toLowerCase() === "payment-response") setHeader("X-PAYMENT-RESPONSE", value);
    return setHeader(name, value);
  }) as typeof res.setHeader;
  next();
}

/** Worst-case input spend for one call, in USDC atomic units (suppliers' registered caps). */
export function expectedInputCost(
  deps: Pick<ElfServerDeps, "priceSupplier" | "inference">,
  token: string,
): bigint {
  let cost = 0n;
  if (token === "HBAR" && deps.priceSupplier) cost += BigInt(deps.priceSupplier.maxAmount);
  if (deps.inference) cost += deps.inference.maxCostAtomic;
  return cost;
}

/** PRD runtime rule: expected cost must be <= price x (1 - floor_margin). */
export function marginAllows(genome: Genome, costAtomic: bigint): boolean {
  const price = toAtomic(genome.price_usdc, 6);
  const floorBp = toAtomic(genome.floor_margin, 4); // fraction * 10^4
  return costAtomic * 10_000n <= price * (10_000n - floorBp);
}

export function createElfApp(deps: ElfServerDeps): Express {
  const usdc = USDC[deps.network];
  const priceAtomic = toAtomic(deps.genome.price_usdc, usdc.decimals);
  const route = "GET /token-brief";

  const facilitators = deps.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url }));
  const resourceServer = new x402ResourceServer(facilitators).register(
    deps.network,
    new ExactHederaScheme(),
  );

  resourceServer.onAfterSettle(async (ctx) => {
    const transport = ctx.transportContext as
      | { request?: { adapter?: { req?: Request } }; responseBody?: Buffer }
      | undefined;
    const req = transport?.request?.adapter?.req;
    const body = transport?.responseBody;
    const payer = ctx.result.payer;
    if (!req || !body || !payer || !HederaEntityId.safeParse(payer).success) {
      deps.log("revenue.unlogged", {
        reason: "missing settlement context",
        tx: ctx.result.transaction,
      });
      return;
    }
    if (ctx.requirements.asset !== usdc.tokenId) {
      deps.log("revenue.unlogged", {
        reason: `asset ${ctx.requirements.asset}`,
        tx: ctx.result.transaction,
      });
      return;
    }
    const hederaTxId = normaliseTxId(ctx.result.transaction);
    const requestHash = requestHashOf(req);
    const responseHash = keccak256(new Uint8Array(body));
    req.res?.setHeader(
      "X-NON-RECEIPT",
      JSON.stringify({
        requestHash,
        responseHash,
        payer,
        hederaTxId,
        ledgerTopic: deps.ledgerTopicId,
      }),
    );
    await deps.writer.write({
      v: 1,
      type: "REVENUE",
      elf: deps.name,
      epoch: deps.epoch(),
      counterparty: payer,
      amount: fromAtomic(BigInt(ctx.requirements.amount), usdc.decimals),
      token: "USDC",
      hederaTxId,
      service: "token-brief",
      requestHash,
      responseHash,
    });
    deps.log("revenue.settled", { payer, hederaTxId, amount: ctx.requirements.amount });
  });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  /** Free elf card: what it sells, price, where its books are. */
  app.get("/", (_req, res) => {
    res.json({
      name: deps.name,
      service: deps.genome.service,
      priceUsdc: deps.genome.price_usdc,
      endpoint: `${deps.publicUrl}/token-brief?token=<HBAR|0.0.N>`,
      network: deps.network,
      payTo: deps.accountId,
      asset: usdc.tokenId,
      genomeHash: genomeHash(deps.genome),
      ledgerTopic: deps.ledgerTopicId,
      x402: { version: 2, scheme: "exact", headers: ["PAYMENT-SIGNATURE", "X-PAYMENT"] },
    });
  });
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  // Validate input and check the margin rule BEFORE asking for payment, so a buyer never pays
  // for a job the elf would refuse.
  app.get("/token-brief", (req, res, next) => {
    const parsed = TokenBriefInput.safeParse({ token: req.query.token });
    if (!parsed.success) {
      res.status(400).json({ error: "token must be HBAR or a Hedera token id 0.0.N" });
      return;
    }
    if (!marginAllows(deps.genome, expectedInputCost(deps, parsed.data.token))) {
      deps.log("job.refused", {
        reason: "input cost breaks floor margin",
        token: parsed.data.token,
      });
      res
        .status(503)
        .json({ error: "refusing job: input cost would break the price floor margin" });
      return;
    }
    next();
  });

  app.use(legacyHeaderShim);
  app.use(
    paymentMiddleware(
      {
        [route]: {
          accepts: {
            scheme: "exact",
            network: deps.network,
            payTo: deps.accountId,
            price: { amount: priceAtomic.toString(), asset: usdc.tokenId },
            maxTimeoutSeconds: 120,
          },
          description: `Token brief by ${deps.name}: supply, holder concentration, key-based risk flags, HBAR price, model summary`,
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  app.get("/token-brief", async (req, res) => {
    const input = TokenBriefInput.parse({ token: req.query.token });
    try {
      const brief = await tokenBrief(input, {
        mirror: deps.mirror,
        buyer: deps.buyer,
        priceSupplier: deps.priceSupplier,
        inference: deps.inference,
        now: deps.now,
      });
      res.json({ elf: deps.name, requestHash: requestHashOf(req), brief });
    } catch (err) {
      // A 4xx/5xx makes the middleware cancel settlement: the buyer is not charged.
      if (err instanceof UnknownToken) {
        res.status(404).json({ error: err.message });
        return;
      }
      deps.log("job.failed", { error: String(err) });
      res.status(502).json({ error: "brief failed; you were not charged" });
    }
  });

  return app;
}
