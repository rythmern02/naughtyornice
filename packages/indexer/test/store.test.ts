import { PGlite } from "@electric-sql/pglite";
import { canonicalJson, signDecision, signLedgerMessage } from "@non/shared";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { LedgerSource, MirrorTransaction } from "../src/reconcile.js";
import {
  CachedSource,
  checkDecisions,
  migrate,
  reconcileLedger,
  type Sql,
  syncTopic,
} from "../src/store.js";

const USDC = "0.0.429274";
const ELF = "0.0.1001";
const BUYER = "0.0.3003";
const SUPPLIER = "0.0.2002";
const NAME = "tinsel.elves.naughtyornice.eth";
const LEDGER = "0.0.50";
const DECISIONS = "0.0.60";
const H = (c: string) => `0x${c.repeat(64)}` as const;
const key = privateKeyToAccount(generatePrivateKey());

const tx = (id: string, from: string, to: string, amount: bigint): MirrorTransaction => ({
  transactionId: id,
  consensusTimestamp: "1796479279.873362104",
  result: "SUCCESS",
  name: "CRYPTOTRANSFER",
  nonce: 0,
  scheduled: false,
  transfers: [],
  tokenTransfers: [
    { tokenId: USDC, account: from, amount: -amount },
    { tokenId: USDC, account: to, amount },
  ],
});

function chain() {
  const topics: Record<string, string[]> = { [LEDGER]: [], [DECISIONS]: [] };
  const txs: Record<string, MirrorTransaction[]> = {};
  const calls = { tx: 0 };
  const source: LedgerSource = {
    async *topicMessages(topicId, afterSeq = 0) {
      for (const [i, body] of (topics[topicId] ?? []).entries()) {
        if (i + 1 > afterSeq)
          yield { sequenceNumber: i + 1, consensusTimestamp: `1.${i}`, body, chunked: false };
      }
    },
    async transactions(id) {
      calls.tx += 1;
      return txs[id] ?? [];
    },
    async ecdsaSigner(a) {
      return a === ELF ? key.address : null;
    },
  };
  return { topics, txs, calls, source };
}

const mirrorId = (s: string) => s.replace("@", "-").replace(/\.(\d+)$/, "-$1");

async function paidCall(c: ReturnType<typeof chain>, n: number, opts: { costLine?: boolean } = {}) {
  const rev = `${BUYER}@17960000${n}.000000001`;
  const cost = `${ELF}@17960000${n}.000000002`;
  c.txs[mirrorId(rev)] = [tx(rev, BUYER, ELF, 50_000n)];
  c.txs[mirrorId(cost)] = [tx(cost, ELF, SUPPLIER, 3_000n)];
  const common = { v: 1, elf: NAME, epoch: 0, requestHash: H("a") } as const;
  if (opts.costLine !== false) {
    const line = await signLedgerMessage(
      {
        ...common,
        type: "COST",
        counterparty: SUPPLIER,
        amount: "0.003000",
        token: "USDC",
        hederaTxId: cost,
        category: "input",
      },
      key,
    );
    c.topics[LEDGER]?.push(canonicalJson(line as never));
  }
  const line = await signLedgerMessage(
    {
      ...common,
      type: "REVENUE",
      counterparty: BUYER,
      amount: "0.050000",
      token: "USDC",
      hederaTxId: rev,
      service: "token-brief",
      responseHash: H("b"),
    },
    key,
  );
  c.topics[LEDGER]?.push(canonicalJson(line as never));
  const d = await signDecision(
    {
      ...common,
      type: "DECISION",
      service: "token-brief",
      responseHash: H("b"),
      revenueTxId: rev,
      mode: "normal",
      model: "nemotron-3-super-120b",
      inputs: [{ supplier: "vouch-price", action: "bought", reason: "required", hederaTxId: cost }],
    },
    key,
  );
  c.topics[DECISIONS]?.push(canonicalJson(d as never));
  return { rev, cost };
}

async function db(): Promise<Sql> {
  const sql = new PGlite() as unknown as Sql;
  await migrate(sql);
  await migrate(sql); // idempotent
  return sql;
}

describe("postgres indexer", () => {
  it("syncs incrementally, reconciles each line, caches Mirror lookups", async () => {
    const sql = await db();
    const c = chain();
    await paidCall(c, 1);
    await paidCall(c, 2);
    expect(await syncTopic(sql, c.source, LEDGER)).toBe(4);
    expect(await syncTopic(sql, c.source, LEDGER)).toBe(0);
    await paidCall(c, 3);
    expect(await syncTopic(sql, c.source, LEDGER)).toBe(2);

    const cached = new CachedSource(sql, c.source);
    const fleet = [{ name: NAME, hederaAccountId: ELF }];
    const r = await reconcileLedger({
      sql,
      source: cached,
      topicId: LEDGER,
      network: "hedera:testnet",
      fleet,
    });
    expect([r.lines, r.matched]).toEqual([6, 6]);
    const before = c.calls.tx;
    await reconcileLedger({
      sql,
      source: cached,
      topicId: LEDGER,
      network: "hedera:testnet",
      fleet,
    });
    expect(c.calls.tx).toBe(before); // second pass served from mirror_tx
    const { rows } = await sql.query<{ n: number }>(
      "select count(*)::int as n from ledger_lines where ok",
    );
    expect(rows[0]?.n).toBe(6);
  });

  it("flags a duplicated line instead of counting it twice", async () => {
    const sql = await db();
    const c = chain();
    await paidCall(c, 1);
    c.topics[LEDGER]?.push(c.topics[LEDGER]?.[1] as string); // REVENUE line replayed after a crash
    await syncTopic(sql, c.source, LEDGER);
    const r = await reconcileLedger({
      sql,
      source: new CachedSource(sql, c.source),
      topicId: LEDGER,
      network: "hedera:testnet",
      fleet: [{ name: NAME, hederaAccountId: ELF }],
    });
    expect([r.lines, r.matched]).toEqual([3, 2]);
    const { rows } = await sql.query<{ reason: string }>(
      "select reason from ledger_lines where not ok",
    );
    expect(rows[0]?.reason).toMatch(/already claimed by line 2/);
  });

  it("cross-checks decisions against the ledger", async () => {
    const sql = await db();
    const c = chain();
    await paidCall(c, 1);
    await paidCall(c, 2, { costLine: false }); // input bought but its COST line never landed
    c.topics[DECISIONS]?.push("not json");
    const fleet = [{ name: NAME, hederaAccountId: ELF }];
    await syncTopic(sql, c.source, LEDGER);
    await syncTopic(sql, c.source, DECISIONS);
    const cached = new CachedSource(sql, c.source);
    await reconcileLedger({
      sql,
      source: cached,
      topicId: LEDGER,
      network: "hedera:testnet",
      fleet,
    });
    const d = await checkDecisions({
      sql,
      source: cached,
      topicId: DECISIONS,
      ledgerTopicId: LEDGER,
      elf: fleet[0] as never,
    });
    expect(d).toEqual({ lines: 3, ok: 1 });
    const { rows } = await sql.query<{ seq: number; flags: string[] }>(
      "select seq::int as seq, flags from decisions order by seq",
    );
    expect(rows.map((r) => r.flags)).toEqual([[], ["NO_COST_LINE:vouch-price"], ["SCHEMA"]]);
  });
});
