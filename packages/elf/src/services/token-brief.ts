import { z } from "zod";
import { type Mirror, MirrorNotFound, type TokenInfo } from "../mirror.js";
import type { Job, PlannedInput, ServiceDef } from "./types.js";

export const TokenBriefInput = z.object({
  token: z.union([z.literal("HBAR"), z.string().regex(/^0\.0\.\d{1,12}$/)]),
});
export type TokenBriefInput = z.infer<typeof TokenBriefInput>;

export const RISK_FLAGS = [
  "ADMIN_KEY",
  "FREEZE_KEY",
  "WIPE_KEY",
  "SUPPLY_KEY_MINTABLE",
  "PAUSE_KEY",
  "PAUSED",
  "KYC_KEY",
  "CUSTOM_FEES",
  "FEE_SCHEDULE_KEY",
  "DELETED",
  "NEW_TOKEN_UNDER_7_DAYS",
  "TREASURY_OVER_50_PCT",
  "TOP10_OVER_50_PCT",
  "NOT_FUNGIBLE",
] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

/** Price fields we accept from a price supplier. Anything else in its response is ignored. */
export const PriceQuote = z.object({ price: z.coerce.number().positive().finite() });

const HOLDER_SCAN_PAGES = 10;
const PAGE = 100;

export interface TokenBrief {
  token: string;
  asOf: string;
  facts: {
    name: string;
    symbol: string;
    type: string;
    decimals: number;
    totalSupply: string;
    maxSupply: string;
    treasury: string | null;
    createdAt: string;
    treasuryShare: string | null;
    top10Share: string | null;
    holdersScanned: number;
    holderScanComplete: boolean;
  } | null;
  price: { pair: string; usd: number; source: string } | null;
  riskFlags: RiskFlag[];
  summary: string | null;
  inputs: Array<{ supplier: string; hederaTxId: string }>;
  notes: string[];
}

/** Share as a 4-dp decimal string, exact integer arithmetic. */
function share(part: bigint, total: bigint): string | null {
  if (total <= 0n) return null;
  const bp = (part * 10_000n) / total;
  return `${bp / 10_000n}.${(bp % 10_000n).toString().padStart(4, "0")}`;
}

export function riskFlags(
  t: TokenInfo,
  nowSeconds: number,
  shares: { treasury: string | null; top10: string | null },
): RiskFlag[] {
  const f: RiskFlag[] = [];
  if (t.admin_key) f.push("ADMIN_KEY");
  if (t.freeze_key) f.push("FREEZE_KEY");
  if (t.wipe_key) f.push("WIPE_KEY");
  if (t.supply_key && t.supply_type === "INFINITE") f.push("SUPPLY_KEY_MINTABLE");
  if (t.pause_key) f.push("PAUSE_KEY");
  if (t.pause_status === "PAUSED") f.push("PAUSED");
  if (t.kyc_key) f.push("KYC_KEY");
  const fees = t.custom_fees;
  if (
    fees &&
    (fees.fixed_fees?.length ?? 0) +
      (fees.fractional_fees?.length ?? 0) +
      (fees.royalty_fees?.length ?? 0) >
      0
  ) {
    f.push("CUSTOM_FEES");
  }
  if (t.fee_schedule_key) f.push("FEE_SCHEDULE_KEY");
  if (t.deleted) f.push("DELETED");
  const created = Number(t.created_timestamp.split(".")[0]);
  if (nowSeconds - created < 7 * 86_400) f.push("NEW_TOKEN_UNDER_7_DAYS");
  if (shares.treasury !== null && Number(shares.treasury) > 0.5) f.push("TREASURY_OVER_50_PCT");
  if (shares.top10 !== null && Number(shares.top10) > 0.5) f.push("TOP10_OVER_50_PCT");
  if (t.type !== "FUNGIBLE_COMMON") f.push("NOT_FUNGIBLE");
  return f;
}

async function holderStats(mirror: Mirror, t: TokenInfo) {
  const total = BigInt(t.total_supply);
  let treasuryBal = 0n;
  if (t.treasury_account_id) {
    const r = await mirror.tokenBalances(t.token_id, `account.id=${t.treasury_account_id}`);
    treasuryBal = BigInt(r.balances[0]?.balance ?? 0);
  }
  const balances: bigint[] = [];
  let query = `limit=${PAGE}`;
  let complete = false;
  for (let page = 0; page < HOLDER_SCAN_PAGES; page++) {
    const r = await mirror.tokenBalances(t.token_id, query);
    for (const b of r.balances) balances.push(BigInt(b.balance));
    const next = r.links.next;
    if (!next) {
      complete = true;
      break;
    }
    query = next.split("?")[1] ?? "";
  }
  balances.sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  const top10 = balances.slice(0, 10).reduce((s, b) => s + b, 0n);
  return {
    treasuryShare: share(treasuryBal, total),
    top10Share: complete ? share(top10, total) : null,
    holdersScanned: balances.length,
    holderScanComplete: complete,
  };
}

export const tokenBriefService: ServiceDef<TokenBriefInput> = {
  name: "token-brief",
  path: "/token-brief",
  usage: "?token=<HBAR|0.0.N>",
  description:
    "Token brief: supply, holder concentration, key-based risk flags, HBAR price, model summary",
  parseInput(req) {
    const r = TokenBriefInput.safeParse({ token: req.query.token });
    return r.success
      ? { ok: true, input: r.data }
      : { ok: false, error: "token must be HBAR or a Hedera token id 0.0.N" };
  },
  plan(input, env) {
    const p: PlannedInput[] = [];
    const price = env.supplier("price");
    if (input.token === "HBAR" && price)
      p.push({ supplier: price, category: "input", optional: false });
    if (env.inference) p.push({ supplier: env.inference, category: "inference", optional: true });
    return p;
  },
  async run(input, job) {
    return { brief: await tokenBrief(input, job) };
  },
};

export async function tokenBrief(input: TokenBriefInput, job: Job): Promise<TokenBrief> {
  const now = job.now;
  const priceSupplier = job.supplier("price");
  const brief: TokenBrief = {
    token: input.token,
    asOf: now.toISOString(),
    facts: null,
    price: null,
    riskFlags: [],
    summary: null,
    inputs: [],
    notes: [],
  };

  if (input.token === "HBAR") {
    brief.notes.push("HBAR is the native asset: no token keys, treasury or custom fees.");
    const p = await job.buy(priceSupplier, { query: { pair: "HBAR-USDC" } }, PriceQuote, {
      optional: false,
    });
    if (p && priceSupplier) {
      brief.price = { pair: "HBAR-USDC", usd: p.data.price, source: priceSupplier.id };
      brief.inputs.push({ supplier: priceSupplier.id, hederaTxId: p.hederaTxId });
    }
  } else {
    let t: TokenInfo;
    try {
      t = await job.mirror.token(input.token);
    } catch (err) {
      if (err instanceof MirrorNotFound) throw new UnknownToken(input.token);
      throw err;
    }
    const stats = t.type === "FUNGIBLE_COMMON" ? await holderStats(job.mirror, t) : null;
    brief.facts = {
      name: t.name,
      symbol: t.symbol,
      type: t.type,
      decimals: Number(t.decimals),
      totalSupply: t.total_supply,
      maxSupply: t.max_supply,
      treasury: t.treasury_account_id,
      createdAt: new Date(Number(t.created_timestamp.split(".")[0]) * 1000).toISOString(),
      treasuryShare: stats?.treasuryShare ?? null,
      top10Share: stats?.top10Share ?? null,
      holdersScanned: stats?.holdersScanned ?? 0,
      holderScanComplete: stats?.holderScanComplete ?? false,
    };
    brief.riskFlags = riskFlags(t, Math.floor(now.getTime() / 1000), {
      treasury: brief.facts.treasuryShare,
      top10: brief.facts.top10Share,
    });
    if (stats && !stats.holderScanComplete) {
      brief.notes.push(`more than ${stats.holdersScanned} holders: top-10 share not computed`);
    }
    brief.notes.push("no market price source is registered for HTS tokens yet");
  }

  const facts = JSON.stringify({
    token: brief.token,
    facts: brief.facts,
    price: brief.price,
    riskFlags: brief.riskFlags,
  });
  const s = await job.infer(
    "You write 3-sentence risk briefs for trading agents. Use only the JSON facts given. Plain prose, no JSON, no advice.",
    facts,
    { optional: true },
  );
  if (s) {
    brief.summary = s.text;
    brief.inputs.push({ supplier: "inference", hederaTxId: s.hederaTxId });
  } else if (job.deps.mode === "low-balance") {
    brief.notes.push("low-balance mode: model summary skipped");
  }
  return brief;
}

export class UnknownToken extends Error {
  constructor(token: string) {
    super(`unknown token ${token}`);
  }
}
