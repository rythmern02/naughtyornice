import {
  HEDERA_TESTNET,
  type LedgerMessage,
  LedgerMessage as LedgerMessageSchema,
  recoverLedgerSigner,
  SEPOLIA,
  TOKEN_DECIMALS,
  toAtomic,
  toMirrorTxId,
  USDC,
} from "@non/shared";
import type { Address } from "viem";

export interface TopicMessage {
  sequenceNumber: number;
  consensusTimestamp: string;
  /** UTF-8 message body. */
  body: string;
  /** Multi-chunk HCS messages are not part of the ledger format (each line fits one chunk). */
  chunked: boolean;
}

export interface MirrorTransfer {
  account: string;
  amount: bigint;
}

export interface MirrorTransaction {
  transactionId: string;
  consensusTimestamp: string;
  result: string;
  name: string;
  nonce: number;
  scheduled: boolean;
  transfers: MirrorTransfer[];
  tokenTransfers: Array<MirrorTransfer & { tokenId: string }>;
}

/** Read-only view of the chain the reconciler needs. Implemented over Mirror Node REST. */
export interface LedgerSource {
  /** Messages in sequence order, optionally only those after `afterSeq`. */
  topicMessages(topicId: string, afterSeq?: number): AsyncIterable<TopicMessage>;
  /** All records sharing this transaction ID (Mirror form 0.0.x-s-n); [] if unknown. */
  transactions(mirrorTxId: string): Promise<MirrorTransaction[]>;
  /** EVM address derived from the account's ECDSA key; null if the account has no ECDSA key. */
  ecdsaSigner(accountId: string): Promise<Address | null>;
}

export interface FleetEntry {
  name: string;
  hederaAccountId: string;
}

export type LineResult =
  | {
      seq: number;
      /** Consensus timestamp of the HCS message. */
      consensusTimestamp?: string;
      ok: true;
      counterparty: string;
      type: LedgerMessage["type"];
      elf: string;
      hederaTxId: string;
      amount: string;
      token: string;
      txConsensusTimestamp: string;
    }
  | {
      seq: number;
      consensusTimestamp?: string;
      ok: false;
      reason: string;
      type?: string;
      elf?: string;
      hederaTxId?: string;
    };

export interface ReconcileReport {
  topicId: string;
  network: string;
  checkedAt: string;
  lines: number;
  matched: number;
  /** Matched share in basis points (10000 = 100%). */
  matchedBp: number;
  results: LineResult[];
}

function netFor(transfers: MirrorTransfer[], account: string): bigint {
  return transfers.filter((t) => t.account === account).reduce((s, t) => s + t.amount, 0n);
}

/**
 * Match every `non.ledger` line to a real transfer. A line is matched only if:
 * - it parses as a REVENUE or COST line and was signed by the key of the elf's Hedera account;
 * - its `hederaTxId` is a SUCCESS crypto transfer on Mirror Node;
 * - in that transfer, the elf's net change and the counterparty's net change in the line's token
 *   are exactly +amount/-amount (REVENUE) or -amount/+amount (COST);
 * - no other line from the same elf with the same type claims the same transaction.
 */
export async function reconcile(opts: {
  source: LedgerSource;
  topicId: string;
  network: typeof HEDERA_TESTNET | "hedera:mainnet";
  fleet: FleetEntry[];
  now?: () => Date;
}): Promise<ReconcileReport> {
  const { source, network } = opts;
  const fleet = new Map(opts.fleet.map((e) => [e.name, e.hederaAccountId]));
  const signerCache = new Map<string, Address | null>();
  const claimed = new Map<string, number>();
  const results: LineResult[] = [];

  for await (const msg of source.topicMessages(opts.topicId)) {
    results.push({ ...(await checkLine(msg)), consensusTimestamp: msg.consensusTimestamp });
  }

  async function checkLine(msg: TopicMessage): Promise<LineResult> {
    const seq = msg.sequenceNumber;
    if (msg.chunked) return { seq, ok: false, reason: "chunked message" };
    let json: unknown;
    try {
      json = JSON.parse(msg.body);
    } catch {
      return { seq, ok: false, reason: "not JSON" };
    }
    const parsed = LedgerMessageSchema.safeParse(json);
    if (!parsed.success)
      return { seq, ok: false, reason: `schema: ${parsed.error.issues[0]?.message ?? "invalid"}` };
    const line = parsed.data;
    const base = { seq, type: line.type, elf: line.elf };

    const chain = line.chain ?? HEDERA_TESTNET;
    if (chain === SEPOLIA)
      return { ...base, ok: false, reason: "Sepolia lines are reconciled from phase 5" };
    if (chain !== network) return { ...base, ok: false, reason: `line is for ${chain}` };

    const account = fleet.get(line.elf);
    if (!account) return { ...base, ok: false, reason: "elf not in fleet registry" };
    if (!signerCache.has(account)) signerCache.set(account, await source.ecdsaSigner(account));
    const expected = signerCache.get(account);
    if (!expected) return { ...base, ok: false, reason: "elf account has no ECDSA key" };
    let signer: Address;
    try {
      signer = await recoverLedgerSigner(line);
    } catch {
      return { ...base, ok: false, reason: "bad signature" };
    }
    if (signer.toLowerCase() !== expected.toLowerCase()) {
      return { ...base, ok: false, reason: "signed by a key that is not the elf's" };
    }

    const hederaTxId = line.hederaTxId as string;
    const claimKey = `${line.elf}|${line.type}|${hederaTxId}`;
    const prior = claimed.get(claimKey);
    if (prior !== undefined)
      return {
        ...base,
        hederaTxId,
        ok: false,
        reason: `transaction already claimed by line ${prior}`,
      };

    const records = await source.transactions(toMirrorTxId(hederaTxId));
    const tx = records.find((r) => r.nonce === 0 && !r.scheduled);
    if (!tx)
      return { ...base, hederaTxId, ok: false, reason: "transaction not found on Mirror Node" };
    if (tx.result !== "SUCCESS")
      return { ...base, hederaTxId, ok: false, reason: `transaction result ${tx.result}` };
    if (tx.name !== "CRYPTOTRANSFER")
      return { ...base, hederaTxId, ok: false, reason: `transaction is ${tx.name}` };

    const atomic = toAtomic(line.amount, TOKEN_DECIMALS[line.token]);
    const sign = line.type === "REVENUE" ? 1n : -1n;
    const transfers =
      line.token === "HBAR"
        ? tx.transfers
        : tx.tokenTransfers.filter((t) => t.tokenId === USDC[network].tokenId);
    const elfNet = netFor(transfers, account);
    const cpNet = netFor(transfers, line.counterparty);
    if (elfNet !== sign * atomic || cpNet !== -sign * atomic) {
      return {
        ...base,
        hederaTxId,
        ok: false,
        reason: `amounts differ: elf ${elfNet}, counterparty ${cpNet}, line ${sign * atomic}`,
      };
    }
    claimed.set(claimKey, seq);
    return {
      seq,
      ok: true,
      counterparty: line.counterparty,
      type: line.type,
      elf: line.elf,
      hederaTxId,
      amount: line.amount,
      token: line.token,
      txConsensusTimestamp: tx.consensusTimestamp,
    };
  }

  const matched = results.filter((r) => r.ok).length;
  return {
    topicId: opts.topicId,
    network,
    checkedAt: (opts.now ?? (() => new Date()))().toISOString(),
    lines: results.length,
    matched,
    matchedBp: results.length === 0 ? 0 : Math.floor((matched * 10_000) / results.length),
    results,
  };
}
