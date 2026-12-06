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
      chunk_info: z
        .object({
          total: z.number(),
          number: z.number().optional(),
          initial_transaction_id: z
            .object({ account_id: z.string(), transaction_valid_start: z.string() })
            .partial()
            .optional(),
        })
        .nullable()
        .optional(),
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

  /** GET with up to 4 attempts: network errors, timeouts, 429 and 5xx are retried with backoff. */
  private async get(path: string): Promise<unknown | null> {
    let last: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      try {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 404) return null;
        if (res.status === 429 || res.status >= 500) {
          last = new Error(`mirror ${path}: HTTP ${res.status}`);
          continue;
        }
        if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("mirror ")) throw err;
        last = err;
      }
    }
    throw last;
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

  /**
   * Whole messages, with multi-chunk HCS messages reassembled (verdicts on non.santa can exceed one
   * 1024-byte chunk). Ledger lines never use this: a chunked ledger line is invalid by format.
   * A reassembled message carries the sequence number and timestamp of its last chunk.
   */
  async *wholeMessages(topicId: string): AsyncIterable<TopicMessage> {
    const pending = new Map<string, { total: number; parts: Map<number, Buffer> }>();
    let path: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=asc`;
    while (path) {
      const raw = await this.get(path);
      if (raw === null) throw new Error(`topic ${topicId} not found`);
      const page = TopicMessagesPage.parse(raw);
      for (const m of page.messages) {
        const bytes = Buffer.from(m.message, "base64");
        const ci = m.chunk_info;
        if (!ci || ci.total <= 1) {
          yield {
            sequenceNumber: m.sequence_number,
            consensusTimestamp: m.consensus_timestamp,
            body: bytes.toString("utf8"),
            chunked: false,
          };
          continue;
        }
        const id = `${ci.initial_transaction_id?.account_id}@${ci.initial_transaction_id?.transaction_valid_start}`;
        const p = pending.get(id) ?? { total: ci.total, parts: new Map<number, Buffer>() };
        p.parts.set(ci.number ?? p.parts.size + 1, bytes);
        pending.set(id, p);
        if (p.parts.size === p.total) {
          pending.delete(id);
          const ordered = [...p.parts.entries()].sort(([a], [b]) => a - b).map(([, b]) => b);
          yield {
            sequenceNumber: m.sequence_number,
            consensusTimestamp: m.consensus_timestamp,
            body: Buffer.concat(ordered).toString("utf8"),
            chunked: false,
          };
        }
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
