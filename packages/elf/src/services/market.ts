import {
  CMC_DEX_VENUES,
  CMC_ID_HBAR,
  type CmcClient,
  type CmcDexPair,
  CmcError,
  type CmcInfo,
  type CmcQuote,
} from "@non/shared";

/**
 * Market data from CoinMarketCap for the elves' services. Each field says which CMC endpoint it
 * came from (see CMC_ENDPOINTS in @non/shared). CMC data is free to the elf: it costs credits, not
 * USDC, so it never appears as a COST line and never changes what the buyer pays.
 */

export const MARKET_FLAGS = [
  "NOT_LISTED_ON_CMC",
  "UNRANKED_ON_CMC",
  "RANK_OVER_500",
  "THIN_VOLUME_UNDER_1PCT_OF_MCAP",
  "SWING_24H_OVER_15PCT",
  "SWING_7D_OVER_30PCT",
  "LISTED_UNDER_90_DAYS",
] as const;
export type MarketFlag = (typeof MARKET_FLAGS)[number];

export interface MarketBlock {
  source: "coinmarketcap";
  cmcId: number;
  name: string;
  symbol: string;
  /** /v2/cryptocurrency/quotes/latest */
  rank: number | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  change1hPct: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  volumeToMarketCap: number | null;
  lastUpdated: string | null;
  /** /v2/cryptocurrency/info */
  category: string | null;
  tags: string[];
  dateAdded: string | null;
  website: string | null;
  contracts: Array<{ chain: string; address: string }>;
  /** /v4/dex/spot-pairs/latest, for chains CMC's DEX API covers */
  dexPairs: Array<{
    pair: string;
    dex: string;
    network: string;
    priceUsd: number | null;
    liquidityUsd: number | null;
    volume24hUsd: number | null;
  }>;
  flags: MarketFlag[];
}

const round = (n: number | null | undefined, dp = 4) =>
  n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10 ** dp) / 10 ** dp;

/** Which CMC asset a token-brief request is about: HBAR by id, a Hedera token by address, else a symbol. */
export async function resolveCmcId(cmc: CmcClient, token: string): Promise<number | null> {
  if (token === "HBAR") return CMC_ID_HBAR;
  if (/^0\.0\.\d+$/.test(token)) return (await cmc.infoByAddress(token))?.id ?? null;
  return (await cmc.quoteBySymbol(token))?.id ?? null;
}

export function marketFlags(q: CmcQuote, info: CmcInfo | null, now: Date): MarketFlag[] {
  const f: MarketFlag[] = [];
  const u = q.quote.USD;
  if (q.cmc_rank === null) f.push("UNRANKED_ON_CMC");
  else if (q.cmc_rank > 500) f.push("RANK_OVER_500");
  if (u.market_cap && u.volume_24h !== null && u.volume_24h / u.market_cap < 0.01)
    f.push("THIN_VOLUME_UNDER_1PCT_OF_MCAP");
  if (u.percent_change_24h !== null && Math.abs(u.percent_change_24h) > 15)
    f.push("SWING_24H_OVER_15PCT");
  if (u.percent_change_7d !== null && Math.abs(u.percent_change_7d) > 30)
    f.push("SWING_7D_OVER_30PCT");
  const added = info?.date_added ?? q.date_added;
  if (added && now.getTime() - Date.parse(added) < 90 * 86_400_000) f.push("LISTED_UNDER_90_DAYS");
  return f;
}

/** Quote + facts (+ DEX pairs where covered) for one CMC asset. */
export async function marketBlock(
  cmc: CmcClient,
  id: number,
  now: Date,
  notes: string[],
): Promise<MarketBlock> {
  const [q, info] = await Promise.all([cmc.quoteById(id), cmc.infoById(id).catch(() => null)]);
  const u = q.quote.USD;
  const contracts = (info?.contract_address ?? []).map((c) => ({
    chain: c.platform.name,
    address: c.contract_address,
  }));
  let dexPairs: MarketBlock["dexPairs"] = [];
  const evm = contracts.find(
    (c) =>
      CMC_DEX_VENUES[c.chain] &&
      /^0x[0-9a-fA-F]{40}$/.test(c.address) &&
      !/^0x(e{40}|0{40})$/i.test(c.address), // native-asset placeholders
  );
  if (evm) {
    const venue = CMC_DEX_VENUES[evm.chain] as { network: string; dex: string };
    try {
      const pairs: CmcDexPair[] = await cmc.dexPairs(venue.network, venue.dex, evm.address);
      dexPairs = pairs.map((p) => ({
        pair: p.name,
        dex: p.dex_slug,
        network: p.network_slug,
        priceUsd: round(p.quote[0]?.price, 8),
        liquidityUsd: round(p.quote[0]?.liquidity, 0),
        volume24hUsd: round(p.quote[0]?.volume_24h, 0),
      }));
    } catch (err) {
      if (!(err instanceof CmcError)) throw err;
      notes.push(`CMC DEX pairs unavailable on ${venue.network}: ${err.code}`);
    }
  } else if (contracts.some((c) => c.chain.startsWith("Hedera"))) {
    notes.push("CMC's DEX API does not cover Hedera yet: no on-chain pair data");
  }
  return {
    source: "coinmarketcap",
    cmcId: q.id,
    name: q.name,
    symbol: q.symbol,
    rank: q.cmc_rank,
    priceUsd: round(u.price, 8),
    marketCapUsd: round(u.market_cap, 0),
    volume24hUsd: round(u.volume_24h, 0),
    change1hPct: round(u.percent_change_1h, 2),
    change24hPct: round(u.percent_change_24h, 2),
    change7dPct: round(u.percent_change_7d, 2),
    volumeToMarketCap:
      u.market_cap && u.volume_24h !== null ? round(u.volume_24h / u.market_cap, 4) : null,
    lastUpdated: u.last_updated ?? null,
    category: info?.category ?? null,
    tags: (info?.tags ?? []).slice(0, 8),
    dateAdded: info?.date_added ?? q.date_added ?? null,
    website: info?.urls?.website?.[0] ?? null,
    contracts: contracts.slice(0, 6),
    dexPairs,
    flags: marketFlags(q, info, now),
  };
}

export type Momentum = "up" | "down" | "flat";

export interface MarketContext {
  source: "coinmarketcap";
  cmcId: number;
  symbol: string;
  /** Price when the call was made: what Santa grades the call against, 7 days on. */
  priceAtCallUsd: number;
  change24hPct: number | null;
  change7dPct: number | null;
  /** 7-day momentum: |change| under 2% is flat. */
  momentum: Momentum;
  /** /v3/fear-and-greed/latest */
  fearGreed: { value: number; label: string } | null;
  /** /v1/global-metrics/quotes/latest */
  btcDominancePct: number | null;
  totalMarketCapChange24hPct: number | null;
}

export function momentumOf(change7d: number | null): Momentum {
  if (change7d === null || Math.abs(change7d) < 2) return "flat";
  return change7d > 0 ? "up" : "down";
}

/** Market context for a "higher in 7 days?" call. */
export async function marketContext(cmc: CmcClient, symbol: string): Promise<MarketContext> {
  const id = symbol === "HBAR" ? CMC_ID_HBAR : await resolveCmcId(cmc, symbol);
  if (id === null) throw new CmcError("quotes/latest", 400, `no CMC asset for ${symbol}`);
  const [q, fg, g] = await Promise.all([
    cmc.quoteById(id),
    cmc.fearAndGreed().catch(() => null),
    cmc.globalMetrics().catch(() => null),
  ]);
  const u = q.quote.USD;
  if (u.price === null) throw new CmcError("quotes/latest", 400, `no price for ${symbol}`);
  return {
    source: "coinmarketcap",
    cmcId: q.id,
    symbol: q.symbol,
    priceAtCallUsd: round(u.price, 8) as number,
    change24hPct: round(u.percent_change_24h, 2),
    change7dPct: round(u.percent_change_7d, 2),
    momentum: momentumOf(u.percent_change_7d),
    fearGreed: fg ? { value: fg.value, label: fg.value_classification } : null,
    btcDominancePct: g ? round(g.btc_dominance, 2) : null,
    totalMarketCapChange24hPct: g
      ? round(g.quote.USD.total_market_cap_yesterday_percentage_change, 2)
      : null,
  };
}

/** Does the news lean agree with what the market has been doing? Context for the buyer, not a change to the lean. */
export function agreement(
  lean: "YES" | "NO" | "ABSTAIN",
  m: Momentum,
): "agrees" | "against-the-trend" | "no-trend" | "abstained" {
  if (lean === "ABSTAIN") return "abstained";
  if (m === "flat") return "no-trend";
  return (lean === "YES") === (m === "up") ? "agrees" : "against-the-trend";
}
