import { PublicKey } from "@hiero-ledger/sdk";
import { type Address, getAddress } from "viem";
import { z } from "zod";
import type { LedgerSource, MirrorTransaction, TopicMessage } from "./reconcile.js";

const Int = z.union([z.number(), z.string()]).transform((v) => BigInt(v));

const TopicMessagesPage = z.object({
  messages: z.array(
    z.object({
      consensus_timestamp: z.string(),
      message: z.string(),
      sequence_number: z.number(),
      chunk_info: z.object({ total: z.number() }).nullable().optional(),
    }),
  ),
  links: z.object({ next: z.string().nullable() }),
});

const TransactionsPage = z.object({
  transactions: z.array(
    z.object({
      transaction_id: z.string(),
      consensus_timestamp: z.string(),
      result: z.string(),
      name: z.string(),
      nonce: z.number(),
      scheduled: z.boolean(),
      transfers: z.array(z.object({ account: z.string(), amount: Int })).default([]),
      token_transfers: z
        .array(z.object({ token_id: z.string(), account: z.string(), amount: Int }))
        .default([]),
    }),
  ),
});

const Account = z.object({
  account: z.string(),
  key: z.object({ _type: z.string(), key: z.string() }).nullable(),
});

/** LedgerSource over the public Mirror Node REST API (read-only, no keys). */
export class MirrorLedgerSource implements LedgerSource {
  constructor(
    readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async get(path: string): Promise<unknown | null> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
    return res.json();
  }

  async *topicMessages(topicId: string, afterSeq = 0): AsyncIterable<TopicMessage> {
    let path: string | null =
      `/api/v1/topics/${topicId}/messages?limit=100&order=asc` +
      (afterSeq > 0 ? `&sequencenumber=gt:${afterSeq}` : "");
    while (path) {
      const raw = await this.get(path);
      if (raw === null) throw new Error(`topic ${topicId} not found`);
      const page = TopicMessagesPage.parse(raw);
      for (const m of page.messages) {
        yield {
          sequenceNumber: m.sequence_number,
          consensusTimestamp: m.consensus_timestamp,
          body: Buffer.from(m.message, "base64").toString("utf8"),
          chunked: (m.chunk_info?.total ?? 1) > 1,
        };
      }
      path = page.links.next;
    }
  }

  async transactions(mirrorTxId: string): Promise<MirrorTransaction[]> {
    const raw = await this.get(`/api/v1/transactions/${mirrorTxId}`);
    if (raw === null) return [];
    return TransactionsPage.parse(raw).transactions.map((t) => ({
      transactionId: t.transaction_id,
      consensusTimestamp: t.consensus_timestamp,
      result: t.result,
      name: t.name,
      nonce: t.nonce,
      scheduled: t.scheduled,
      transfers: t.transfers,
      tokenTransfers: t.token_transfers.map((x) => ({
        tokenId: x.token_id,
        account: x.account,
        amount: x.amount,
      })),
    }));
  }

  async ecdsaSigner(accountId: string): Promise<Address | null> {
    const raw = await this.get(`/api/v1/accounts/${accountId}`);
    if (raw === null) return null;
    const acct = Account.parse(raw);
    if (acct.key?._type !== "ECDSA_SECP256K1") return null;
    return getAddress(`0x${PublicKey.fromStringECDSA(acct.key.key).toEvmAddress()}`);
  }
}
