import {
  DecisionMessage,
  type HEDERA_MAINNET,
  type HEDERA_TESTNET,
  recoverDecisionSigner,
} from "@non/shared";
import type { Address } from "viem";
import {
  type FleetEntry,
  type LedgerSource,
  type MirrorTransaction,
  type ReconcileReport,
  reconcile,
  type TopicMessage,
} from "./reconcile.js";

/** The slice of a Postgres client the indexer uses: `pg` Pool/Client and PGlite both fit. */
export interface Sql {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * Postgres is a cache, never the source of truth: every row can be rebuilt from HCS + Mirror Node.
 * Tables:
 *  - topic_messages: raw HCS messages per topic (ledger and per-elf decision topics)
 *  - mirror_tx: Mirror Node transaction records, fetched once per transaction id
 *  - ledger_lines: one row per non.ledger message with its reconciliation flag (ok / reason)
 *  - decisions: one row per DECISION message with its flags (signature, ledger cross-check)
 */
export const SCHEMA = `
create table if not exists topic_messages (
  topic_id text not null,
  seq bigint not null,
  consensus_ts text not null,
  body text not null,
  chunked boolean not null,
  primary key (topic_id, seq)
);
create table if not exists mirror_tx (
  mirror_tx_id text primary key,
  records jsonb not null,
  fetched_at timestamptz not null default now()
);
create table if not exists ledger_lines (
  topic_id text not null,
  seq bigint not null,
  ok boolean not null,
  reason text,
  type text,
  elf text,
  hedera_tx_id text,
  amount text,
  token text,
  tx_consensus_ts text,
  checked_at timestamptz not null,
  primary key (topic_id, seq)
);
create index if not exists ledger_lines_tx on ledger_lines (hedera_tx_id);
create table if not exists decisions (
  topic_id text not null,
  seq bigint not null,
  elf text,
  epoch integer,
  service text,
  request_hash text,
  revenue_tx_id text,
  mode text,
  model text,
  inputs jsonb,
  ok boolean not null,
  flags text[] not null,
  checked_at timestamptz not null,
  primary key (topic_id, seq)
);
`;

export async function migrate(sql: Sql): Promise<void> {
  for (const stmt of SCHEMA.split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await sql.query(stmt);
}

/** Copy new HCS messages of a topic into Postgres. Returns how many were added. */
export async function syncTopic(sql: Sql, source: LedgerSource, topicId: string): Promise<number> {
  const { rows } = await sql.query<{ max: string | null }>(
    "select max(seq)::text as max from topic_messages where topic_id = $1",
    [topicId],
  );
  const after = Number(rows[0]?.max ?? 0);
  let added = 0;
  for await (const m of source.topicMessages(topicId, after)) {
    if (m.sequenceNumber <= after) continue;
    await sql.query(
      `insert into topic_messages (topic_id, seq, consensus_ts, body, chunked)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [topicId, m.sequenceNumber, m.consensusTimestamp, m.body, m.chunked],
    );
    added += 1;
  }
  return added;
}

const bigintJson = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}n` : x));
const reviveBigint = (s: string): MirrorTransaction[] =>
  JSON.parse(s, (_k, x) =>
    typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x,
  );

/**
 * A LedgerSource that reads topic messages from Postgres and caches Mirror transactions there.
 * Only final records are cached (a transaction id Mirror does not know yet is asked again later).
 */
export class CachedSource implements LedgerSource {
  constructor(
    private readonly sql: Sql,
    private readonly mirror: LedgerSource,
  ) {}

  async *topicMessages(topicId: string, afterSeq = 0): AsyncIterable<TopicMessage> {
    const { rows } = await this.sql.query<{
      seq: string;
      consensus_ts: string;
      body: string;
      chunked: boolean;
    }>(
      "select seq::text, consensus_ts, body, chunked from topic_messages where topic_id = $1 and seq > $2 order by seq",
      [topicId, afterSeq],
    );
    for (const r of rows) {
      yield {
        sequenceNumber: Number(r.seq),
        consensusTimestamp: r.consensus_ts,
        body: r.body,
        chunked: r.chunked,
      };
    }
  }

  async transactions(mirrorTxId: string): Promise<MirrorTransaction[]> {
    const { rows } = await this.sql.query<{ records: string }>(
      "select records::text as records from mirror_tx where mirror_tx_id = $1",
      [mirrorTxId],
    );
    if (rows[0]) return reviveBigint(rows[0].records);
    const records = await this.mirror.transactions(mirrorTxId);
    if (records.length > 0) {
      await this.sql.query(
        "insert into mirror_tx (mirror_tx_id, records) values ($1, $2::jsonb) on conflict do nothing",
        [mirrorTxId, bigintJson(records)],
      );
    }
    return records;
  }

  ecdsaSigner(accountId: string): Promise<Address | null> {
    return this.mirror.ecdsaSigner(accountId);
  }
}

/** Re-run reconciliation over the cached ledger topic and store one flag per line. */
export async function reconcileLedger(opts: {
  sql: Sql;
  source: LedgerSource;
  topicId: string;
  network: typeof HEDERA_TESTNET | typeof HEDERA_MAINNET;
  fleet: FleetEntry[];
  now?: () => Date;
}): Promise<ReconcileReport> {
  const report = await reconcile(opts);
  for (const r of report.results) {
    await opts.sql.query(
      `insert into ledger_lines (topic_id, seq, ok, reason, type, elf, hedera_tx_id, amount, token, tx_consensus_ts, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (topic_id, seq) do update set ok = excluded.ok, reason = excluded.reason, type = excluded.type,
         elf = excluded.elf, hedera_tx_id = excluded.hedera_tx_id, amount = excluded.amount, token = excluded.token,
         tx_consensus_ts = excluded.tx_consensus_ts, checked_at = excluded.checked_at`,
      [
        opts.topicId,
        r.seq,
        r.ok,
        r.ok ? null : r.reason,
        r.type ?? null,
        r.elf ?? null,
        r.hederaTxId ?? null,
        r.ok ? r.amount : null,
        r.ok ? r.token : null,
        r.ok ? r.txConsensusTimestamp : null,
        report.checkedAt,
      ],
    );
  }
  return report;
}

/**
 * Check every DECISION line on an elf's decisions topic:
 * - BAD_SIGNATURE / WRONG_SIGNER: not signed by the elf's account key
 * - WRONG_ELF: the line names another elf
 * - NO_REVENUE_LINE: revenueTxId has no matched REVENUE line from this elf on non.ledger
 * - NO_COST_LINE: a bought input's hederaTxId has no matched COST line from this elf
 */
export async function checkDecisions(opts: {
  sql: Sql;
  source: LedgerSource;
  topicId: string;
  ledgerTopicId: string;
  elf: FleetEntry;
  now?: () => Date;
}): Promise<{ lines: number; ok: number }> {
  const { sql } = opts;
  const checkedAt = (opts.now ?? (() => new Date()))().toISOString();
  const signer = await opts.source.ecdsaSigner(opts.elf.hederaAccountId);
  const matched = async (type: string, txId: string) => {
    const { rows } = await sql.query(
      "select 1 from ledger_lines where topic_id = $1 and ok and type = $2 and elf = $3 and hedera_tx_id = $4 limit 1",
      [opts.ledgerTopicId, type, opts.elf.name, txId],
    );
    return rows.length > 0;
  };
  let lines = 0;
  let ok = 0;
  for await (const m of new CachedSource(sql, opts.source).topicMessages(opts.topicId)) {
    // Post-quantum messages share the topic (docs/POST_QUANTUM.md). They are over one HCS chunk
    // and are checked by the judge, not here.
    if (m.chunked || isPqMessage(m.body)) continue;
    lines += 1;
    const flags: string[] = [];
    let d: DecisionMessage | null = null;
    try {
      d = DecisionMessage.parse(JSON.parse(m.body));
    } catch {
      flags.push("SCHEMA");
    }
    if (d) {
      if (d.elf !== opts.elf.name) flags.push("WRONG_ELF");
      try {
        const who = await recoverDecisionSigner(d);
        if (!signer || who.toLowerCase() !== signer.toLowerCase()) flags.push("WRONG_SIGNER");
      } catch {
        flags.push("BAD_SIGNATURE");
      }
      if (d.revenueTxId && !(await matched("REVENUE", d.revenueTxId)))
        flags.push("NO_REVENUE_LINE");
      for (const i of d.inputs) {
        if (i.action === "bought" && i.hederaTxId && !(await matched("COST", i.hederaTxId))) {
          flags.push(`NO_COST_LINE:${i.supplier}`);
        }
      }
    }
    if (flags.length === 0) ok += 1;
    await sql.query(
      `insert into decisions (topic_id, seq, elf, epoch, service, request_hash, revenue_tx_id, mode, model, inputs, ok, flags, checked_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
       on conflict (topic_id, seq) do update set ok = excluded.ok, flags = excluded.flags, checked_at = excluded.checked_at`,
      [
        opts.topicId,
        m.sequenceNumber,
        d?.elf ?? null,
        d?.epoch ?? null,
        d?.service ?? null,
        d?.requestHash ?? null,
        d?.revenueTxId ?? null,
        d?.mode ?? null,
        d?.model ?? null,
        JSON.stringify(d?.inputs ?? []),
        flags.length === 0,
        flags,
        checkedAt,
      ],
    );
  }
  return { lines, ok };
}

function isPqMessage(body: string): boolean {
  try {
    const t = (JSON.parse(body) as { type?: unknown }).type;
    return t === "PQ_KEY" || t === "PQ_ATTEST";
  } catch {
    return false;
  }
}
