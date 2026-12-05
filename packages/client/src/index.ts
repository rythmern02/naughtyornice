import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader, wrapFetchWithPayment } from "@x402/fetch";
import { type ClientHederaSigner, createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { type Hex, keccak256 } from "viem";
import { z } from "zod";

/** Receipt an elf attaches to every paid response (`X-NON-RECEIPT`). */
export const ElfReceipt = z.object({
  requestHash: z.string().regex(/^0x[0-9a-f]{64}$/),
  responseHash: z.string().regex(/^0x[0-9a-f]{64}$/),
  payer: z.string(),
  hederaTxId: z.string(),
  ledgerTopic: z.string(),
});
export type ElfReceipt = z.infer<typeof ElfReceipt>;

export interface CallResult<T = unknown> {
  status: number;
  data: T;
  /** Hedera transaction that paid for this call (from the x402 settlement header). */
  hederaTxId: string | null;
  receipt: ElfReceipt | null;
  /** keccak256 of the exact response bytes; equals receipt.responseHash when the elf is honest. */
  responseHash: Hex;
  receiptMatches: boolean;
}

/** Build an x402 Hedera signer from an account ID and a hex/DER private key. */
export function hederaSigner(
  accountId: string,
  privateKey: string,
  opts: { keyType: "ecdsa" | "ed25519"; network?: "hedera:testnet" | "hedera:mainnet" },
): ClientHederaSigner {
  const key =
    opts.keyType === "ecdsa"
      ? PrivateKey.fromStringECDSA(privateKey.replace(/^0x/, ""))
      : PrivateKey.fromStringED25519(privateKey);
  return createClientHederaSigner(accountId, key, { network: opts.network ?? "hedera:testnet" });
}

/**
 * Call an elf by URL and pay with x402 on Hedera. `maxAmount` (atomic units of the elf's asset)
 * is a hard cap: requirements above it are never signed. From phase 4 a name like
 * `tinsel.elves.naughtyornice.eth` will resolve to the URL via ENS (`agent-endpoint[web]`).
 */
export async function callElf<T = unknown>(opts: {
  url: string;
  signer: ClientHederaSigner;
  maxAmount: bigint;
  network?: "hedera:testnet" | "hedera:mainnet";
  init?: RequestInit;
  fetchImpl?: typeof fetch;
}): Promise<CallResult<T>> {
  const network = opts.network ?? "hedera:testnet";
  const client = new x402Client()
    .register(network, new ExactHederaScheme(opts.signer))
    .registerPolicy((_v, accepts) =>
      accepts.filter((r) => r.network === network && BigInt(r.amount) <= opts.maxAmount),
    );
  const paidFetch = wrapFetchWithPayment(opts.fetchImpl ?? fetch, client);
  const res = await paidFetch(opts.url, { headers: { accept: "application/json" }, ...opts.init });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const responseHash = keccak256(bytes);
  const settlementHeader =
    res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  const settlement = settlementHeader ? decodePaymentResponseHeader(settlementHeader) : null;
  const receiptHeader = res.headers.get("x-non-receipt");
  const parsedReceipt = receiptHeader ? ElfReceipt.safeParse(JSON.parse(receiptHeader)) : null;
  const receipt = parsedReceipt?.success ? parsedReceipt.data : null;
  const text = new TextDecoder().decode(bytes);
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // non-JSON body: return the text
  }
  return {
    status: res.status,
    data: data as T,
    hederaTxId: settlement?.success ? (settlement.transaction ?? null) : null,
    receipt,
    responseHash,
    receiptMatches: receipt !== null && receipt.responseHash === responseHash,
  };
}
