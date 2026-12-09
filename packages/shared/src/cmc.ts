import { Resolver } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { z } from "zod";

/**
 * CoinMarketCap Pro API client: the market-data source for the elves (token-brief, news-to-signal)
 * and the ground truth Santa uses to grade an elf's calls (packages/judge/src/cmc-grade.ts).
 *
 * Every endpoint the project calls is named here, and nowhere else:
 */
export const CMC_ENDPOINTS = {
  /** Price, market cap, volume, 1h/24h/7d change, rank. */
  quotesLatest: "/v2/cryptocurrency/quotes/latest",
  /** Token facts: category, tags, date added, contract addresses per chain, website. Also maps a Hedera token id (address=0.0.N) to a CMC asset. */
  info: "/v2/cryptocurrency/info",
  /** Price at a past time, to grade a "higher in 7 days?" call. */
  quotesHistorical: "/v2/cryptocurrency/quotes/historical",
  /** Whole-market context: total market cap, BTC dominance, their 24h change. */
  globalMetrics: "/v1/global-metrics/quotes/latest",
  /** CMC Fear & Greed index. */
  fearAndGreed: "/v3/fear-and-greed/latest",
  /** DEX spot pairs for a token's contract on an EVM network. */
  dexSpotPairs: "/v4/dex/spot-pairs/latest",
} as const;
export type CmcEndpoint = keyof typeof CMC_ENDPOINTS;

export const CMC_BASE_URL = "https://pro-api.coinmarketcap.com";

/** CMC's own id for HBAR (Hedera), so the native asset never depends on a symbol search. */
export const CMC_ID_HBAR = 4642;

const Status = z.object({
  error_code: z.coerce.number(),
  error_message: z.string().nullable().optional(),
  credit_count: z.number().optional(),
});

const UsdQuote = z.object({
  price: z.number().nullable(),
  volume_24h: z.number().nullable(),
  percent_change_1h: z.number().nullable().optional(),
  percent_change_24h: z.number().nullable(),
  percent_change_7d: z.number().nullable(),
  market_cap: z.number().nullable(),
  last_updated: z.string().optional(),
});

export const CmcQuote = z.object({
  id: z.number(),
  name: z.string(),
  symbol: z.string(),
  slug: z.string().optional(),
  cmc_rank: z.number().nullable(),
  date_added: z.string().nullable().optional(),
  circulating_supply: z.number().nullable().optional(),
  max_supply: z.number().nullable().optional(),
  platform: z.object({ name: z.string(), token_address: z.string() }).nullable().optional(),
  quote: z.object({ USD: UsdQuote }),
});
export type CmcQuote = z.infer<typeof CmcQuote>;

export const CmcInfo = z.object({
  id: z.number(),
  name: z.string(),
  symbol: z.string(),
  category: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  date_added: z.string().nullable().optional(),
  urls: z
    .object({ website: z.array(z.string()).optional() })
    .partial()
    .optional(),
  contract_address: z
    .array(
      z.object({
        contract_address: z.string(),
        platform: z.object({
          name: z.string(),
          coin: z.object({ slug: z.string() }).partial().optional(),
        }),
      }),
    )
    .optional(),
});
export type CmcInfo = z.infer<typeof CmcInfo>;

const HistoricalPoint = z.object({
  timestamp: z.string(),
  quote: z.object({ USD: z.object({ price: z.number(), timestamp: z.string().optional() }) }),
});
export type CmcHistoricalPoint = z.infer<typeof HistoricalPoint>;

export const CmcGlobal = z.object({
  btc_dominance: z.number(),
  eth_dominance: z.number().optional(),
  quote: z.object({
    USD: z.object({
      total_market_cap: z.number(),
      total_volume_24h: z.number(),
      total_market_cap_yesterday_percentage_change: z.number().optional(),
    }),
  }),
});
export type CmcGlobal = z.infer<typeof CmcGlobal>;

export const CmcFearGreed = z.object({
  value: z.number(),
  value_classification: z.string(),
  update_time: z.string(),
});
export type CmcFearGreed = z.infer<typeof CmcFearGreed>;

export const CmcDexPair = z.object({
  name: z.string(),
  dex_slug: z.string(),
  network_slug: z.string(),
  contract_address: z.string(),
  quote: z
    .array(
      z.object({
        price: z.number().nullable().optional(),
        volume_24h: z.number().nullable().optional(),
        liquidity: z.number().nullable().optional(),
      }),
    )
    .min(1),
});
export type CmcDexPair = z.infer<typeof CmcDexPair>;

export class CmcError extends Error {
  constructor(
    readonly endpoint: string,
    readonly code: number,
    message: string,
  ) {
    super(`CMC ${endpoint}: ${code} ${message}`);
  }
}

/** One raw exchange, kept for evidence: the URL without the key, the status block and the body. */
export interface CmcExchange {
  endpoint: string;
  url: string;
  at: string;
  httpStatus: number;
  credits: number;
  body: unknown;
}

export interface CmcClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Cache time for identical GETs, ms. Keeps a busy elf inside the plan's credits. */
  cacheMs?: number;
  timeoutMs?: number;
  now?: () => number;
  /** Called after every real (uncached) call: the evidence trail. Never sees the key. */
  onExchange?: (x: CmcExchange) => void;
}

export class CmcClient {
  readonly baseUrl: string;
  /** Credits spent by this process, from CMC's own `status.credit_count`. */
  creditsUsed = 0;
  calls = 0;
  private readonly cache = new Map<string, { at: number; body: unknown }>();

  constructor(private readonly opts: CmcClientOptions) {
    this.baseUrl = opts.baseUrl ?? CMC_BASE_URL;
  }

  /** A client from the environment, or null when no CMC_API_KEY is set (the elf then runs without CMC). */
  static fromEnv(env: NodeJS.ProcessEnv = process.env, extra: Partial<CmcClientOptions> = {}) {
    const apiKey = env.CMC_API_KEY?.trim();
    if (!apiKey) return null;
    const dns = env.CMC_DNS_SERVER?.trim();
    return new CmcClient({
      apiKey,
      ...(dns && { fetchImpl: fetchViaDns(dns) }),
      ...extra,
    });
  }

  private async get<T extends z.ZodType>(
    endpoint: CmcEndpoint,
    params: Record<string, string | number | undefined>,
    data: T,
  ): Promise<z.infer<T>> {
    const path = CMC_ENDPOINTS[endpoint];
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const url = `${this.baseUrl}${path}${qs.size ? `?${qs}` : ""}`;
    const now = this.opts.now?.() ?? Date.now();
    const hit = this.cache.get(url);
    let body: unknown;
    if (hit && now - hit.at < (this.opts.cacheMs ?? 60_000)) {
      body = hit.body;
    } else {
      const res = await (this.opts.fetchImpl ?? fetch)(url, {
        headers: { "X-CMC_PRO_API_KEY": this.opts.apiKey, accept: "application/json" },
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 10_000),
      });
      body = await res.json().catch(() => null);
      const status = Status.safeParse((body as { status?: unknown } | null)?.status);
      const credits = status.success ? (status.data.credit_count ?? 0) : 0;
      this.calls++;
      this.creditsUsed += credits;
      this.opts.onExchange?.({
        endpoint: path,
        url,
        at: new Date(now).toISOString(),
        httpStatus: res.status,
        credits,
        body,
      });
      if (!res.ok || !status.success || status.data.error_code !== 0) {
        throw new CmcError(
          path,
          status.success ? status.data.error_code : res.status,
          (status.success && status.data.error_message) || `HTTP ${res.status}`,
        );
      }
      this.cache.set(url, { at: now, body });
    }
    return data.parse((body as { data: unknown }).data);
  }

  /** `/v2/cryptocurrency/quotes/latest` by CMC id. */
  async quoteById(id: number): Promise<CmcQuote> {
    const d = await this.get(
      "quotesLatest",
      { id, convert: "USD" },
      z.record(z.string(), CmcQuote),
    );
    const q = d[String(id)];
    if (!q) throw new CmcError(CMC_ENDPOINTS.quotesLatest, 400, `no quote for id ${id}`);
    return q;
  }

  /** `/v2/cryptocurrency/quotes/latest` by symbol: CMC returns every asset with that symbol, best rank first here. */
  async quoteBySymbol(symbol: string): Promise<CmcQuote | null> {
    const d = await this.get(
      "quotesLatest",
      { symbol, convert: "USD" },
      z.record(z.string(), z.array(CmcQuote)),
    );
    const all = d[symbol.toUpperCase()] ?? [];
    return (
      all
        .filter((q) => q.cmc_rank !== null)
        .sort((a, b) => (a.cmc_rank as number) - (b.cmc_rank as number))[0] ??
      all[0] ??
      null
    );
  }

  /** `/v2/cryptocurrency/info` by CMC id. */
  async infoById(id: number): Promise<CmcInfo> {
    const d = await this.get("info", { id }, z.record(z.string(), CmcInfo));
    const i = d[String(id)];
    if (!i) throw new CmcError(CMC_ENDPOINTS.info, 400, `no info for id ${id}`);
    return i;
  }

  /**
   * `/v2/cryptocurrency/info?address=` : which CMC asset a contract is. Works for Hedera token ids
   * (0.0.N) as well as EVM addresses. Null when CMC does not list it.
   */
  async infoByAddress(address: string): Promise<CmcInfo | null> {
    try {
      const d = await this.get("info", { address }, z.record(z.string(), CmcInfo));
      return Object.values(d)[0] ?? null;
    } catch (err) {
      if (err instanceof CmcError && err.code === 400) return null;
      throw err;
    }
  }

  /** `/v2/cryptocurrency/quotes/historical`: price points between two times. */
  async historical(
    id: number,
    opts: { start: Date; end: Date; interval?: string; count?: number },
  ): Promise<CmcHistoricalPoint[]> {
    const d = await this.get(
      "quotesHistorical",
      {
        id,
        time_start: opts.start.toISOString(),
        time_end: opts.end.toISOString(),
        interval: opts.interval ?? "5m",
        count: opts.count ?? 10,
        convert: "USD",
      },
      z.union([
        z.object({ quotes: z.array(HistoricalPoint) }),
        z.record(z.string(), z.object({ quotes: z.array(HistoricalPoint) })),
      ]),
    );
    if (Array.isArray((d as { quotes?: unknown }).quotes))
      return (d as { quotes: CmcHistoricalPoint[] }).quotes;
    const first = Object.values(d as Record<string, { quotes: CmcHistoricalPoint[] }>)[0];
    return first?.quotes ?? [];
  }

  /** Price closest to `at` (within `toleranceMs`), from historical quotes. */
  async priceAt(
    id: number,
    at: Date,
    toleranceMs = 30 * 60_000,
  ): Promise<{ price: number; timestamp: string } | null> {
    const pts = await this.historical(id, {
      start: new Date(at.getTime() - toleranceMs),
      end: new Date(at.getTime() + toleranceMs),
      interval: "5m",
      count: 30,
    });
    let best: CmcHistoricalPoint | null = null;
    for (const p of pts) {
      if (
        !best ||
        Math.abs(Date.parse(p.timestamp) - at.getTime()) <
          Math.abs(Date.parse(best.timestamp) - at.getTime())
      )
        best = p;
    }
    return best ? { price: best.quote.USD.price, timestamp: best.timestamp } : null;
  }

  /** `/v1/global-metrics/quotes/latest`. */
  globalMetrics(): Promise<CmcGlobal> {
    return this.get("globalMetrics", { convert: "USD" }, CmcGlobal);
  }

  /** `/v3/fear-and-greed/latest`. */
  fearAndGreed(): Promise<CmcFearGreed> {
    return this.get("fearAndGreed", {}, CmcFearGreed);
  }

  /** `/v4/dex/spot-pairs/latest`: the deepest pairs for a token contract on one DEX. */
  async dexPairs(
    network: string,
    dex: string,
    baseAddress: string,
    limit = 3,
  ): Promise<CmcDexPair[]> {
    const pairs = await this.get(
      "dexSpotPairs",
      {
        network_slug: network,
        dex_slug: dex,
        base_asset_contract_address: baseAddress,
        sort: "liquidity",
        limit,
      },
      z.array(CmcDexPair),
    );
    // CMC returned 100 pairs for limit=3 in testing: cap here too
    return pairs.slice(0, limit);
  }
}

/** EVM networks where we look a token up on CMC's DEX API, with the DEX to read. Hedera is not covered by it. */
export const CMC_DEX_VENUES: Record<string, { network: string; dex: string }> = {
  Ethereum: { network: "ethereum", dex: "uniswap-v3" },
};

/**
 * A fetch that resolves the host through a chosen DNS server. For networks whose resolver blocks
 * the API host (seen locally while building this); production uses plain fetch.
 */
export function fetchViaDns(server: string): typeof fetch {
  const resolver = new Resolver();
  resolver.setServers([server]);
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const [ip] = await resolver.resolve4(url.hostname);
    if (!ip) throw new Error(`no A record for ${url.hostname}`);
    return new Promise<Response>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: ip,
          servername: url.hostname,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: { ...(init?.headers as Record<string, string>), host: url.hostname },
          signal: init?.signal ?? undefined,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 0 })),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
  }) as typeof fetch;
}
