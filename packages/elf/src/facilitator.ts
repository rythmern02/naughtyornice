import { AccountId, Client, type PrivateKey } from "@hiero-ledger/sdk";
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import {
  createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction,
  createHederaVerifyPayerSignature,
  type FacilitatorHederaSigner,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/facilitator";
import express, { type Express } from "express";
import { z } from "zod";

/**
 * Self-hosted x402 facilitator: the fallback when public facilitators are down. Wiring follows the
 * @x402/hedera 2.33.0 README. It pays network fees, so it only serves payments whose `payTo` is
 * one of our own elves; anyone else gets 403 and our fee payer is never spent on their traffic.
 */
export function createFacilitatorApp(deps: {
  network: "hedera:testnet" | "hedera:mainnet";
  feePayer: string;
  feePayerKey: PrivateKey;
  allowedPayTo: () => ReadonlySet<string>;
  log: (event: string, data: Record<string, unknown>) => void;
}): Express {
  const buildClient = (network: string) =>
    (network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(
      AccountId.fromString(deps.feePayer),
      deps.feePayerKey,
    );
  const signer: FacilitatorHederaSigner = {
    getAddresses: () => [deps.feePayer],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction(buildClient, deps.feePayerKey),
    verifyPayerSignature: createHederaVerifyPayerSignature(),
    preflightTransfer: createHederaPreflightTransfer(),
  };
  const facilitator = new x402Facilitator().register(
    deps.network,
    new ExactHederaScheme(signer, { aliasPolicy: "reject" }),
  );

  const Body = z.object({
    x402Version: z.literal(2),
    paymentPayload: z.looseObject({}),
    paymentRequirements: z.looseObject({ network: z.string(), payTo: z.string() }),
  });

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));

  app.get("/supported", (_req, res) => {
    res.json(facilitator.getSupported());
  });

  const guard = (
    body: unknown,
  ): { ok: true; data: z.infer<typeof Body> } | { ok: false; status: number; reason: string } => {
    const parsed = Body.safeParse(body);
    if (!parsed.success) return { ok: false, status: 400, reason: "invalid_request" };
    const r = parsed.data.paymentRequirements;
    if (r.network !== deps.network)
      return { ok: false, status: 400, reason: "unsupported_network" };
    if (!deps.allowedPayTo().has(r.payTo))
      return { ok: false, status: 403, reason: "pay_to_not_served" };
    return { ok: true, data: parsed.data };
  };

  app.post("/verify", async (req, res) => {
    const g = guard(req.body);
    if (!g.ok) {
      res.status(g.status).json({ isValid: false, invalidReason: g.reason });
      return;
    }
    const out = await facilitator.verify(
      g.data.paymentPayload as unknown as PaymentPayload,
      g.data.paymentRequirements as unknown as PaymentRequirements,
    );
    res.json(out);
  });

  app.post("/settle", async (req, res) => {
    const g = guard(req.body);
    if (!g.ok) {
      res
        .status(g.status)
        .json({ success: false, errorReason: g.reason, transaction: "", network: deps.network });
      return;
    }
    const out = await facilitator.settle(
      g.data.paymentPayload as unknown as PaymentPayload,
      g.data.paymentRequirements as unknown as PaymentRequirements,
    );
    deps.log("facilitator.settle", {
      payTo: g.data.paymentRequirements.payTo,
      success: out.success,
      tx: out.transaction,
    });
    res.json(out);
  });

  return app;
}
