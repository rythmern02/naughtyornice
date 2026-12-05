import { createPublicClient, http, parseAbi } from "viem";
import { z } from "zod";
import type { PlannedInput, ServiceDef } from "./types.js";

/**
 * Counterparty check (PRD § Elf agent spec): before paying an x402 seller, is it who it says it is,
 * what is its ERC-8004 reputation, and does its payTo have a delivery history?
 * Phase 2 accepts an x402 URL; resolving an agent ENS name to its endpoint arrives with phase 4.
 */
export const CounterpartyInput = z.object({
  target: z
    .url({ protocol: /^https$/ })
    .max(512)
    .refine((u) => isPublicHost(new URL(u).hostname), "target must be a public https host"),
});
export type CounterpartyInput = z.infer<typeof CounterpartyInput>;

/** Refuse obvious internal targets: the elf fetches this URL, so it must not be a way into our network. */
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".local")
  )
    return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":")) return false; // IP literals (v4/v6) refused outright
  return h.includes(".");
}

/** paidcheck /check response fields we read; everything else is ignored. */
export const PaidcheckReport = z.object({
  reports: z
    .array(
      z.object({
        payTo: z.string().nullable().optional(),
        network: z.string().nullable().optional(),
        tier: z.string(),
        outcomes: z.record(z.string(), z.string()),
        identity: z
          .object({
            ens: z.string().nullable(),
            registry: z.string().nullable(),
            agentId: z.union([z.string(), z.number()]).nullable(),
          })
          .partial()
          .nullable()
          .optional(),
        hcsRef: z.string().nullable().optional(),
      }),
    )
    .min(1),
});

const PaymentRequired = z.object({
  accepts: z.array(
    z.object({
      network: z.string(),
      payTo: z.string(),
      asset: z.string(),
      amount: z.string().optional(),
    }),
  ),
});

const ERC8004_REPUTATION_HEDERA_TESTNET = "0x8004B663056A597Dffe9eCcC1965A193B7388713";
const REPUTATION_ABI = parseAbi([
  "function getClients(uint256 agentId) view returns (address[])",
  "function getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) view returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)",
]);
const HEDERA_TESTNET_RPC = "https://testnet.hashio.io/api";

const MirrorAccount = z.object({
  account: z.string(),
  created_timestamp: z.string().nullable(),
  deleted: z.boolean().optional(),
  key: z.object({ _type: z.string() }).nullable(),
});
const MirrorTxPage = z.object({
  transactions: z.array(
    z.object({
      result: z.string(),
      consensus_timestamp: z.string(),
      token_transfers: z.array(z.object({ account: z.string(), amount: z.number() })).default([]),
      transfers: z.array(z.object({ account: z.string(), amount: z.number() })).default([]),
    }),
  ),
  links: z.object({ next: z.string().nullable() }),
});

export type Verdict = "trusted" | "caution" | "avoid";

export interface CounterpartyFacts {
  quoteFound: boolean;
  payTo: string | null;
  network: string | null;
  identityTier: string | null;
  outcomes: Record<string, string>;
  agentId: string | null;
  ens: string | null;
  reputation: { count: number; average: string } | null;
  accountAgeDays: number | null;
  paymentsIn7d: number | null;
  distinctPayers7d: number | null;
}

/** Deterministic verdict from facts. The model never decides it. */
export function counterpartyVerdict(f: CounterpartyFacts): { verdict: Verdict; reasons: string[] } {
  const reasons: string[] = [];
  if (!f.quoteFound || !f.payTo)
    return { verdict: "avoid", reasons: ["no valid x402 quote at target"] };
  if (f.identityTier === "bound") reasons.push("payTo bound to a registered identity");
  else reasons.push(`identity tier: ${f.identityTier ?? "unknown"}`);
  if (f.reputation && f.reputation.count > 0)
    reasons.push(
      `ERC-8004 feedback: ${f.reputation.count} entries, average ${f.reputation.average}`,
    );
  if (f.accountAgeDays !== null && f.accountAgeDays < 7)
    reasons.push("payTo account is less than 7 days old");
  if (f.distinctPayers7d !== null) reasons.push(`${f.distinctPayers7d} distinct payers in 7 days`);

  const negativeRep =
    f.reputation !== null && f.reputation.count > 0 && Number(f.reputation.average) < 0;
  if (negativeRep) return { verdict: "avoid", reasons };
  const bound = f.identityTier === "bound";
  const established = (f.accountAgeDays ?? 0) >= 7 && (f.distinctPayers7d ?? 0) >= 3;
  if (bound && established) return { verdict: "trusted", reasons };
  return { verdict: "caution", reasons };
}

export const counterpartyCheckService: ServiceDef<CounterpartyInput> = {
  name: "counterparty-check",
  path: "/counterparty-check",
  usage: "?target=<https x402 URL>",
  description:
    "Counterparty check: identity binding, ERC-8004 reputation and delivery history of an x402 seller",
  parseInput(req) {
    const r = CounterpartyInput.safeParse({ target: req.query.target });
    return r.success
      ? { ok: true, input: r.data }
      : { ok: false, error: "target must be a public https x402 URL" };
  },
  plan(_input, env) {
    const p: PlannedInput[] = [];
    const id = env.supplier("identity");
    if (id) p.push({ supplier: id, category: "input", optional: false });
    if (env.inference) p.push({ supplier: env.inference, category: "inference", optional: true });
    return p;
  },
  async run(input, job) {
    const notes: string[] = [];
    const facts: CounterpartyFacts = {
      quoteFound: false,
      payTo: null,
      network: null,
      identityTier: null,
      outcomes: {},
      agentId: null,
      ens: null,
      reputation: null,
      accountAgeDays: null,
      paymentsIn7d: null,
      distinctPayers7d: null,
    };

    // 1. Free: read the target's own 402 quote (no payment, no redirects followed).
    try {
      const r = await job.fetch(input.target, {
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      const header = r.headers.get("payment-required");
      if (r.status === 402 && header) {
        const q = PaymentRequired.parse(JSON.parse(Buffer.from(header, "base64").toString("utf8")));
        const a = q.accepts.find((x) => x.network.startsWith("hedera:")) ?? q.accepts[0];
        if (a) {
          facts.quoteFound = true;
          facts.payTo = a.payTo;
          facts.network = a.network;
        }
      } else notes.push(`target answered HTTP ${r.status} without an x402 v2 quote`);
    } catch (err) {
      notes.push(`target unreachable: ${(err as Error).message.slice(0, 120)}`);
    }

    // 2. Required: identity binding from a registered supplier.
    const id = await job.buy(
      job.supplier("identity"),
      { body: { url: input.target } },
      PaidcheckReport,
      { optional: false },
    );
    const report = id?.data.reports[0];
    if (report) {
      facts.identityTier = report.tier;
      facts.outcomes = report.outcomes;
      facts.agentId = report.identity?.agentId != null ? String(report.identity.agentId) : null;
      facts.ens = report.identity?.ens ?? null;
      if (!facts.payTo && report.payTo) facts.payTo = report.payTo;
    }

    // 3. Free: ERC-8004 reputation on Hedera testnet, when the seller has an agent id.
    if (facts.agentId && /^\d+$/.test(facts.agentId)) {
      try {
        const rpc = createPublicClient({
          transport: http(HEDERA_TESTNET_RPC, { timeout: 10_000 }),
        });
        const agentId = BigInt(facts.agentId);
        const clients = await rpc.readContract({
          address: ERC8004_REPUTATION_HEDERA_TESTNET,
          abi: REPUTATION_ABI,
          functionName: "getClients",
          args: [agentId],
        });
        if (clients.length > 0) {
          const [count, value, decimals] = await rpc.readContract({
            address: ERC8004_REPUTATION_HEDERA_TESTNET,
            abi: REPUTATION_ABI,
            functionName: "getSummary",
            args: [agentId, clients, "", ""],
          });
          facts.reputation = { count: Number(count), average: formatFixed(value, decimals) };
        } else facts.reputation = { count: 0, average: "0" };
      } catch (err) {
        notes.push(`ERC-8004 read failed: ${(err as Error).message.slice(0, 120)}`);
      }
    }

    // 4. Free: payTo account age and 7-day incoming payment history from Mirror Node.
    if (facts.payTo && /^0\.0\.\d+$/.test(facts.payTo) && facts.network === "hedera:testnet") {
      try {
        const acct = await job.mirror.get(`/api/v1/accounts/${facts.payTo}`, MirrorAccount);
        if (acct.created_timestamp) {
          facts.accountAgeDays = Math.floor(
            (job.now.getTime() / 1000 - Number(acct.created_timestamp.split(".")[0])) / 86_400,
          );
        }
        const since = Math.floor(job.now.getTime() / 1000) - 7 * 86_400;
        let path: string | null =
          `/api/v1/transactions?account.id=${facts.payTo}&limit=100&order=desc&timestamp=gt:${since}`;
        let payments = 0;
        const payers = new Set<string>();
        for (let page = 0; page < 3 && path; page++) {
          const r: z.infer<typeof MirrorTxPage> = await job.mirror.get(path, MirrorTxPage);
          for (const t of r.transactions) {
            if (t.result !== "SUCCESS") continue;
            const moves = t.token_transfers.length > 0 ? t.token_transfers : [];
            if (!moves.some((m) => m.account === facts.payTo && m.amount > 0)) continue;
            payments += 1;
            for (const m of moves) if (m.amount < 0) payers.add(m.account);
          }
          path = r.links.next;
        }
        facts.paymentsIn7d = payments;
        facts.distinctPayers7d = payers.size;
        if (path)
          notes.push("more than 300 transactions in 7 days: history counts are a lower bound");
      } catch (err) {
        notes.push(`Mirror history unavailable: ${(err as Error).message.slice(0, 120)}`);
      }
    }

    const { verdict, reasons } = counterpartyVerdict(facts);
    const s = await job.infer(
      "You explain a counterparty check to a trading agent in 2 plain sentences. Use only the JSON given. The verdict is fixed; do not change it.",
      JSON.stringify({ verdict, reasons, facts }),
      { optional: true },
    );
    return {
      check: {
        target: input.target,
        asOf: job.now.toISOString(),
        verdict,
        reasons,
        facts,
        summary: s?.text ?? null,
        notes,
      },
    };
  },
};

function formatFixed(value: bigint, decimals: number): string {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const frac = decimals > 0 ? `.${(v % base).toString().padStart(decimals, "0")}` : "";
  return `${neg ? "-" : ""}${v / base}${frac}`;
}
