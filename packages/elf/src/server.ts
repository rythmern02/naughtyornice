import {
  agentRegistrationFile,
  agentRegistryId,
  type CmcClient,
  canonicalHash,
  type DecisionInput,
  fromAtomic,
  type Genome,
  genomeHash,
  HEDERA_MAINNET_CHAIN_ID,
  HEDERA_TESTNET_CHAIN_ID,
  HederaEntityId,
  SEPOLIA,
  toAtomic,
  USDC,
} from "@non/shared";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { paymentMiddleware } from "@x402/express";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { type Address, getAddress, type Hex, keccak256 } from "viem";
import type { BalanceMonitor, Mode } from "./balance.js";
import type { Buyer } from "./buyer.js";
import { normaliseTxId } from "./hedera.js";
import type { DecisionWriter, LedgerWriter } from "./ledger.js";
import { type Mirror, MirrorNotFound } from "./mirror.js";
import type { ModelEntry, ModelRegistry } from "./models.js";
import { UnknownContract } from "./services/contract-explainer.js";
import { UnknownToken } from "./services/token-brief.js";
import {
  Job,
  type PlannedInput,
  RequiredInputUnavailable,
  type ServiceDef,
} from "./services/types.js";
import type { Supplier } from "./suppliers.js";

type Log = (event: string, data: Record<string, unknown>) => void;

/** One ElfCheckout `Paid` event (same shape as @non/indexer CheckoutPayment). */
export interface CheckoutPaid {
  elf: Address;
  payer: Address;
  tokenOut: Address;
  amountOut: bigint;
  ref: Hex;
}

/**
 * Sepolia pay-in-any-token (PRD § Uniswap spec): the buyer pays through ElfCheckout with
 * `ref` = the request hash, then calls the elf with `X-CHECKOUT-TX: <tx hash>`.
 */
export interface CheckoutDeps {
  /** ElfCheckout on Sepolia; the card tells buyers where to pay. */
  contract: Address;
  /** Sepolia USDC: the asset the elf must have received. */
  usdc: Address;
  /** The elf's address on Sepolia (its Hedera ECDSA alias). */
  elfAddress: Address;
  payments(
    txHash: Hex,
  ): Promise<{ status: "success" | "reverted" | "missing"; paid: CheckoutPaid[] }>;
}

export interface ElfServerDeps {
  name: string;
  /** Path prefix the elf serves under, e.g. "/elves/tinsel"; "" when it has the host to itself. */
  basePath: string;
  network: "hedera:testnet" | "hedera:mainnet";
  accountId: string;
  genome: Genome;
  service: ServiceDef<unknown>;
  publicUrl: string;
  ledgerTopicId: string;
  decisionsTopicId: string;
  facilitatorUrls: string[];
  mirror: Mirror;
  /** CoinMarketCap client, or null when the elf runs without a CMC key. */
  cmc?: CmcClient | null;
  buyer: Buyer;
  writer: LedgerWriter;
  decisions: DecisionWriter;
  /** The genome's suppliers (allowlisted, by id). */
  suppliers: Supplier[];
  /** Inference suppliers by id, for the model registry's entries. */
  inferenceSuppliers: Map<string, Supplier>;
  models: ModelRegistry;
  balance: BalanceMonitor;
  /** Highest price the elf may charge, as a multiple of its genome price, when inputs get dearer. */
  maxPriceMultiple: number;
  /** keccak256 of the elf's ML-DSA-44 public key, for hybrid genomes (docs/POST_QUANTUM.md). */
  pqKey?: `0x${string}` | undefined;
  /** ERC-8004 identity: the registry on this network and, once minted, the elf's agentId. */
  identity?: { registry: `0x${string}`; agentId?: number | undefined };
  /** Time budget for a paid job's supplier calls, in ms (Heroku's router gives a request 30 s). */
  jobBudgetMs?: number;
  /** Optional: accept ElfCheckout payments on Sepolia as well as x402 on Hedera. */
  checkout?: CheckoutDeps;
  epoch: () => number;
  now: () => Date;
  fetchImpl?: typeof fetch;
  log: Log;
}

const chainIdOf = (network: ElfServerDeps["network"]) =>
  network === "hedera:mainnet" ? HEDERA_MAINNET_CHAIN_ID : HEDERA_TESTNET_CHAIN_ID;

/** Hash of what the buyer asked for: method + path + sorted query. */
export function requestHashOf(req: Request): Hex {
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

/** Model for a mode: the genome's model normally, the supplier's cheapest one at low balance. */
export function modelFor(
  genome: Genome,
  models: ModelRegistry,
  mode: Exclude<Mode, "stopped">,
): ModelEntry {
  return mode === "low-balance" ? models.cheapestLike(genome.model) : models.get(genome.model);
}

/** Worst-case cost of a plan in USDC atomic units: each supplier's registered cap. */
export function planCost(
  plan: PlannedInput[],
  mode: Exclude<Mode, "stopped">,
  model: ModelEntry | null,
): bigint {
  let cost = 0n;
  for (const p of plan) {
    if (p.optional && mode === "low-balance") continue;
    cost +=
      p.category === "inference" && model
        ? BigInt(model.priceAtomic)
        : BigInt(p.supplier.maxAmount);
  }
  return cost;
}

/**
 * PRD runtime rule: expected cost <= price × (1 − floor_margin). If inputs got dearer the elf
 * raises its price just enough to keep the margin, up to `maxMultiple` × its genome price; beyond
 * that it refuses the job. Returns the price in USDC atomic units, or null to refuse.
 */
export function priceFor(genome: Genome, costAtomic: bigint, maxMultiple: number): bigint | null {
  const base = toAtomic(genome.price_usdc, 6);
  const floorBp = toAtomic(genome.floor_margin, 4);
  if (costAtomic * 10_000n <= base * (10_000n - floorBp)) return base;
  const needed = (costAtomic * 10_000n + (10_000n - floorBp) - 1n) / (10_000n - floorBp); // ceil
  const cap = (base * BigInt(Math.round(maxMultiple * 100))) / 100n;
  return needed <= cap ? needed : null;
}

interface Pending {
  input: unknown;
  mode: Exclude<Mode, "stopped">;
  model: ModelEntry | null;
  priceAtomic: bigint;
  job?: Job;
}

export function createElfApp(deps: ElfServerDeps): Express {
  const usdc = USDC[deps.network];
  const svc = deps.service;
  const fullPath = `${deps.basePath}${svc.path}`;
  const supplierFor = (provides: Supplier["provides"]) =>
    deps.suppliers.find((s) => s.provides === provides) ?? null;

  const facilitators = deps.facilitatorUrls.map((url) => new HTTPFacilitatorClient({ url }));
  const resourceServer = new x402ResourceServer(facilitators).register(
    deps.network,
    new ExactHederaScheme(),
  );

  const writeDecision = async (
    pending: Pending | undefined,
    req: Request,
    responseHash: Hex | null,
    revenueTxId: string | null,
  ) => {
    if (!pending?.job) return;
    const inputs: DecisionInput[] = pending.job.decisions.slice(0, 4);
    await deps.decisions
      .write({
        v: 1,
        type: "DECISION",
        elf: deps.name,
        epoch: deps.epoch(),
        service: svc.name,
        requestHash: requestHashOf(req),
        responseHash,
        revenueTxId,
        mode: pending.mode,
        model: pending.job.modelUsed,
        inputs,
      })
      .catch((err) => deps.log("decision.unlogged", { error: String(err) }));
  };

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
      service: svc.name,
      requestHash,
      responseHash,
    });
    await writeDecision(
      req.res?.locals.pending as Pending | undefined,
      req,
      responseHash,
      hederaTxId,
    );
    void deps.balance.refresh().catch(() => {});
    deps.log("revenue.settled", {
      payer,
      hederaTxId,
      amount: ctx.requirements.amount,
      service: svc.name,
    });
  });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  /** Free elf card: what it sells, price, where its books are. */
  app.get(deps.basePath || "/", (_req, res) => {
    res.json({
      name: deps.name,
      service: svc.name,
      description: svc.description,
      priceUsdc: deps.genome.price_usdc,
      endpoint: `${deps.publicUrl}${svc.path}${svc.usage}`,
      network: deps.network,
      payTo: deps.accountId,
      asset: usdc.tokenId,
      genomeHash: genomeHash(deps.genome),
      ledgerTopic: deps.ledgerTopicId,
      decisionsTopic: deps.decisionsTopicId,
      mode: deps.balance.mode,
      crypto: deps.genome.crypto ?? "classical",
      ...(deps.pqKey && {
        pq: { alg: "ML-DSA-44", key: deps.pqKey, attestations: deps.decisionsTopicId },
      }),
      x402: { version: 2, scheme: "exact", headers: ["PAYMENT-SIGNATURE", "X-PAYMENT"] },
      ...(deps.identity?.agentId !== undefined && {
        erc8004: {
          agentRegistry: agentRegistryId(chainIdOf(deps.network), deps.identity.registry),
          agentId: deps.identity.agentId,
          agentURI: `${deps.publicUrl}/registration.json`,
        },
      }),
      ...(deps.checkout && {
        checkout: {
          chain: SEPOLIA,
          contract: deps.checkout.contract,
          asset: deps.checkout.usdc,
          payTo: deps.checkout.elfAddress,
          label: deps.name.split(".")[0],
          ref: "requestHash: canonicalHash({ method, path, query }) of the GET you will send",
          header: "X-CHECKOUT-TX",
        },
      }),
    });
  });
  /** ERC-8004 registration file: the elf's `agentURI` in the Identity Registry. */
  if (deps.identity) {
    const identity = deps.identity;
    app.get(`${deps.basePath}/registration.json`, (_req, res) => {
      const site = deps.publicUrl.slice(0, deps.publicUrl.length - deps.basePath.length);
      res.json(
        agentRegistrationFile({
          name: deps.name,
          description:
            `${svc.description.replace(/\.?$/, ".")} A self-funding NaughtyOrNice elf: it pays for its own inputs, ` +
            `keeps public books on HCS, and lives or dies by an epoch judge. ` +
            `Price ${deps.genome.price_usdc} USDC per call over x402 on ${deps.network}.`,
          image: `${site}/site/elf.svg`,
          services: [
            { name: "web", endpoint: `${deps.publicUrl}${svc.path}` },
            { name: "ENS", endpoint: deps.name, version: "v1" },
          ],
          active: deps.balance.mode !== "stopped",
          ...(identity.agentId !== undefined && {
            registration: {
              chainId: chainIdOf(deps.network),
              registry: identity.registry,
              agentId: identity.agentId,
            },
          }),
        }),
      );
    });
  }
  app.get(`${deps.basePath}/healthz`, (_req, res) => {
    res.json({
      ok: true,
      mode: deps.balance.mode,
      usdcAtomic: deps.balance.balance?.toString() ?? null,
      hbarTinybar: deps.balance.hbar?.toString() ?? null,
    });
  });

  // Before any payment: validate input, pick mode and model, price the job or refuse it.
  // A buyer never pays for a job the elf would refuse.
  app.get(fullPath, (req, res, next) => {
    const parsed = svc.parseInput(req);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const mode = deps.balance.mode;
    if (mode === "stopped") {
      res.status(503).json({ error: "elf has no working capital and is waiting for judgement" });
      return;
    }
    if (deps.balance.hbarShort) {
      // every sale writes HCS lines the elf pays for; selling without HBAR would leave them unlogged
      res.status(503).json({ error: "elf cannot pay to log this sale (HBAR low); retry later" });
      return;
    }
    const model = (() => {
      try {
        return modelFor(deps.genome, deps.models, mode);
      } catch {
        return null;
      }
    })();
    const inference = model ? (deps.inferenceSuppliers.get(model.supplier) ?? null) : null;
    const plan = svc.plan(parsed.input, { supplier: supplierFor, inference, cmc: !!deps.cmc });
    const down = plan.find((p) => !p.optional && deps.buyer.isSuspended(p.supplier.id));
    if (down) {
      // refuse before payment: the job could not be delivered
      res
        .status(503)
        .json({ error: `required supplier ${down.supplier.id} is unavailable; retry later` });
      return;
    }
    const cost = planCost(plan, mode, model);
    const bal = deps.balance.balance;
    if (bal !== null && bal < cost) {
      res.status(503).json({ error: "not enough working capital to buy this job's inputs" });
      return;
    }
    const price = priceFor(deps.genome, cost, deps.maxPriceMultiple);
    if (price === null) {
      deps.log("job.refused", { reason: "input cost breaks floor margin", cost: cost.toString() });
      res
        .status(503)
        .json({ error: "refusing job: input cost would break the price floor margin" });
      return;
    }
    res.locals.pending = { input: parsed.input, mode, model, priceAtomic: price } satisfies Pending;
    next();
  });

  // Sepolia checkout: paid on-chain beforehand, so it skips the x402 middleware entirely.
  const usedCheckouts = new Set<string>();
  app.get(fullPath, async (req, res, next) => {
    const tx = req.header("x-checkout-tx");
    if (!tx) {
      next();
      return;
    }
    const co = deps.checkout;
    if (!co) {
      res.status(400).json({ error: "this elf takes x402 payments on Hedera only" });
      return;
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) {
      res.status(400).json({ error: "X-CHECKOUT-TX must be a 32-byte tx hash" });
      return;
    }
    const txHash = tx.toLowerCase() as Hex;
    if (usedCheckouts.has(txHash)) {
      res.status(409).json({ error: "this payment was already used" });
      return;
    }
    usedCheckouts.add(txHash); // reserved now, released if the job fails (the buyer may retry)
    try {
      const pending = res.locals.pending as Pending;
      const requestHash = requestHashOf(req);
      const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const { status, paid } = await co.payments(txHash);
      const hit = paid.find(
        (p) => eq(p.elf, co.elfAddress) && eq(p.ref, requestHash) && eq(p.tokenOut, co.usdc),
      );
      if (status !== "success" || !hit) {
        usedCheckouts.delete(txHash);
        res.status(402).json({
          error: `no ElfCheckout payment to this elf for this request (tx ${status})`,
          requestHash,
        });
        return;
      }
      if (hit.amountOut < pending.priceAtomic) {
        usedCheckouts.delete(txHash);
        res.status(402).json({
          error: `paid ${hit.amountOut} USDC atomic, price is ${pending.priceAtomic}`,
          requestHash,
        });
        return;
      }
      const body = await runJob(
        req,
        res,
        "your payment is unused: retry with the same X-CHECKOUT-TX",
      );
      if (!body) {
        usedCheckouts.delete(txHash);
        return;
      }
      const bytes = Buffer.from(JSON.stringify(body));
      const responseHash = keccak256(new Uint8Array(bytes));
      const payer = getAddress(hit.payer);
      res.setHeader(
        "X-NON-RECEIPT",
        JSON.stringify({ requestHash, responseHash, payer, txHash, chain: SEPOLIA }),
      );
      res.type("application/json").send(bytes);
      await deps.writer.write({
        v: 1,
        type: "REVENUE",
        elf: deps.name,
        epoch: deps.epoch(),
        chain: SEPOLIA,
        counterparty: payer,
        amount: fromAtomic(hit.amountOut, 6),
        token: "USDC",
        txHash,
        service: svc.name,
        requestHash,
        responseHash,
      });
      await writeDecision(pending, req, responseHash, null);
      deps.log("revenue.checkout", { payer, txHash, amount: hit.amountOut.toString() });
    } catch (err) {
      usedCheckouts.delete(txHash);
      deps.log("checkout.failed", { txHash, error: String(err) });
      if (!res.headersSent) res.status(502).json({ error: "could not verify the payment; retry" });
    }
  });

  app.use(legacyHeaderShim);
  app.use(
    paymentMiddleware(
      {
        [`GET ${fullPath}`]: {
          accepts: {
            scheme: "exact",
            network: deps.network,
            payTo: deps.accountId,
            price: (ctx) => {
              const req = (ctx.adapter as unknown as { req?: Request }).req;
              const pending = req?.res?.locals.pending as Pending | undefined;
              const amount =
                pending?.priceAtomic ?? toAtomic(deps.genome.price_usdc, usdc.decimals);
              return { amount: amount.toString(), asset: usdc.tokenId };
            },
            maxTimeoutSeconds: 120,
          },
          description: `${svc.description} — by ${deps.name}`,
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  /** Run the paid job. Returns the response body, or null after sending an error (not charged). */
  const runJob = async (
    req: Request,
    res: Response,
    /** What the buyer is told about their money when the job fails. */
    unpaid = "you were not charged",
  ): Promise<Record<string, unknown> | null> => {
    const pending = res.locals.pending as Pending;
    const inferenceSupplier = pending.model
      ? (deps.inferenceSuppliers.get(pending.model.supplier) ?? null)
      : null;
    const job = new Job({
      service: svc.name,
      mode: pending.mode,
      buyer: deps.buyer,
      mirror: deps.mirror,
      cmc: deps.cmc ?? null,
      model: pending.model,
      inferenceSupplier,
      supplierFor,
      now: deps.now,
      fetchImpl: deps.fetchImpl ?? fetch,
      deadline: deps.now().getTime() + (deps.jobBudgetMs ?? 20_000),
    });
    pending.job = job;
    try {
      const result = await svc.run(pending.input, job);
      return {
        elf: deps.name,
        service: svc.name,
        mode: pending.mode,
        requestHash: requestHashOf(req),
        ...result,
      };
    } catch (err) {
      // A 4xx/5xx makes the middleware cancel settlement: the buyer is not charged.
      // Inputs already bought were real costs, so the decision trail still records them.
      await writeDecision(pending, req, null, null);
      if (
        err instanceof UnknownToken ||
        err instanceof UnknownContract ||
        err instanceof MirrorNotFound
      ) {
        res.status(404).json({ error: (err as Error).message });
        return null;
      }
      if (err instanceof RequiredInputUnavailable) {
        res.status(502).json({ error: `a required input was unavailable; ${unpaid}` });
        deps.log("job.failed", { reason: "required input", error: String(err) });
        return null;
      }
      deps.log("job.failed", { error: String(err) });
      res.status(502).json({ error: `job failed; ${unpaid}` });
      return null;
    }
  };

  app.get(fullPath, async (req, res) => {
    const body = await runJob(req, res);
    if (body) res.json(body);
  });

  return app;
}
