import type { Client, PrivateKey } from "@hiero-ledger/sdk";
import {
  checkIntent,
  checkTransfer,
  type PaymentIntent,
  type PolicyConfig,
  type SpendLedger,
} from "@non/policy";
import type { PaymentRequirements } from "@x402/core/types";
import type { ClientHederaSigner } from "@x402/hedera";
import { buildX402Transfer, normaliseTxId, parseTransfer } from "./hedera.js";

export class PolicyDenied extends Error {
  constructor(readonly reason: string) {
    super(`policy denied: ${reason}`);
  }
}

/**
 * The only signer an elf has for x402 payments. It builds the transfer, decodes it, runs the
 * deterministic policy on the intent and on the decoded transaction, reserves the spend, and only
 * then signs. Callers must `release` the reservation if the payment is not settled.
 */
export function createPolicySigner(deps: {
  client: Client;
  accountId: string;
  key: PrivateKey;
  policy: PolicyConfig;
  ledger: SpendLedger;
  epoch: () => number;
  /** Called before signing with the intent and the id of the transaction about to be signed. */
  onReserved: (intent: PaymentIntent, hederaTxId: string) => void;
}): ClientHederaSigner {
  return {
    accountId: deps.accountId,
    async createPartiallySignedTransferTransaction(req: PaymentRequirements): Promise<string> {
      const feePayer = req.extra?.feePayer;
      if (typeof feePayer !== "string") throw new PolicyDenied("requirements carry no feePayer");
      if (req.extra?.assetTransferMethod && req.extra.assetTransferMethod !== "cryptoTransfer") {
        throw new PolicyDenied(`asset transfer method ${String(req.extra.assetTransferMethod)}`);
      }
      const intent: PaymentIntent = {
        network: req.network,
        token: req.asset,
        amount: BigInt(req.amount),
        payTo: req.payTo,
        epoch: deps.epoch(),
      };
      const d1 = checkIntent(deps.policy, deps.ledger, intent);
      if (!d1.allow) throw new PolicyDenied(d1.reason);

      const tx = buildX402Transfer(deps.client, deps.accountId, {
        asset: req.asset,
        amount: req.amount,
        payTo: req.payTo,
        feePayer,
      });
      const d2 = checkTransfer(deps.policy, intent, parseTransfer(tx));
      if (!d2.allow) throw new PolicyDenied(d2.reason);

      deps.ledger.reserve(intent);
      deps.onReserved(intent, normaliseTxId(tx.transactionId?.toString() ?? ""));
      const signed = await tx.sign(deps.key);
      return Buffer.from(signed.toBytes()).toString("base64");
    },
  };
}
