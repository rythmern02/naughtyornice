import { CMC_ENDPOINTS, CmcClient, CmcError } from "@non/shared";
import { describe, expect, it } from "vitest";
import {
  agreement,
  marketBlock,
  marketFlags,
  momentumOf,
  resolveCmcId,
} from "../src/services/market.js";

const KEY = "test-key-not-real";
const quote = (over: Record<string, unknown> = {}, usd: Record<string, unknown> = {}) => ({
  id: 4642,
  name: "Hedera",
  symbol: "HBAR",
  cmc_rank: 31,
  date_added: "2019-09-17T00:00:00.000Z",
  quote: {
    USD: {
      price: 0.0484,
      volume_24h: 71_585_996,
      percent_change_1h: 0.1,
      percent_change_24h: 0.17,
      percent_change_7d: -3.5,
      market_cap: 2_149_117_817,
      last_updated: "2026-12-09T17:19:00.000Z",
      ...usd,
    },
  },
  ...over,
});

/** A fake CMC: routes by path, records every request. */
function fakeCmc(routes: Record<string, (q: URLSearchParams) => unknown>) {
  const seen: Array<{ url: string; key: string | null }> = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({
      url: String(input),
      key: ((init?.headers ?? {}) as Record<string, string>)["X-CMC_PRO_API_KEY"] ?? null,
    });
    const route = routes[url.pathname];
    if (!route)
      return new Response(
        JSON.stringify({ status: { error_code: 1006, error_message: "plan", credit_count: 0 } }),
        { status: 403 },
      );
    return new Response(
      JSON.stringify({ status: { error_code: 0, credit_count: 1 }, data: route(url.searchParams) }),
      { status: 200 },
    );
  }) as typeof fetch;
  const exchanges: unknown[] = [];
  const cmc = new CmcClient({ apiKey: KEY, fetchImpl, onExchange: (x) => exchanges.push(x) });
  return { cmc, seen, exchanges };
}

describe("CMC client", () => {
  it("sends the key as a header, never in the URL, and counts CMC's credits", async () => {
    const { cmc, seen, exchanges } = fakeCmc({
      [CMC_ENDPOINTS.quotesLatest]: () => ({ "4642": quote() }),
    });
    const q = await cmc.quoteById(4642);
    expect(q.quote.USD.price).toBe(0.0484);
    expect(seen[0]?.key).toBe(KEY);
    expect(seen[0]?.url).not.toContain(KEY);
    expect(JSON.stringify(exchanges)).not.toContain(KEY);
    expect(cmc.creditsUsed).toBe(1);
  });
  it("caches identical calls so a busy elf stays inside its credits", async () => {
    const { cmc, seen } = fakeCmc({ [CMC_ENDPOINTS.quotesLatest]: () => ({ "4642": quote() }) });
    await cmc.quoteById(4642);
    await cmc.quoteById(4642);
    expect(seen).toHaveLength(1);
  });
  it("raises CMC's own error code", async () => {
    const { cmc } = fakeCmc({});
    await expect(cmc.fearAndGreed()).rejects.toBeInstanceOf(CmcError);
    await expect(cmc.fearAndGreed()).rejects.toMatchObject({ code: 1006 });
  });
  it("maps HBAR, a Hedera token id and a symbol to CMC ids", async () => {
    const { cmc, seen } = fakeCmc({
      [CMC_ENDPOINTS.info]: (q) =>
        q.get("address") === "0.0.731861"
          ? { "21914": { id: 21914, name: "SaucerSwap", symbol: "SAUCE" } }
          : {},
      [CMC_ENDPOINTS.quotesLatest]: () => ({
        BTC: [quote({ id: 38552, cmc_rank: 3480 }), quote({ id: 1, cmc_rank: 1 })],
      }),
    });
    expect(await resolveCmcId(cmc, "HBAR")).toBe(4642);
    expect(await resolveCmcId(cmc, "0.0.731861")).toBe(21914);
    expect(await resolveCmcId(cmc, "BTC")).toBe(1); // best-ranked asset with that symbol
    expect(seen).toHaveLength(2); // HBAR needs no call
  });
});

describe("market flags and context", () => {
  const now = new Date("2026-12-09T17:00:00Z");
  it("flags thin volume, big swings, low rank and new listings", () => {
    const q = quote(
      { cmc_rank: 961, date_added: "2026-11-01T00:00:00Z" },
      { volume_24h: 16_603, market_cap: 7_020_114, percent_change_24h: -18, percent_change_7d: 41 },
    );
    expect(marketFlags(q as never, null, now)).toEqual([
      "RANK_OVER_500",
      "THIN_VOLUME_UNDER_1PCT_OF_MCAP",
      "SWING_24H_OVER_15PCT",
      "SWING_7D_OVER_30PCT",
      "LISTED_UNDER_90_DAYS",
    ]);
    expect(marketFlags(quote() as never, null, now)).toEqual([]);
  });
  it("reads momentum and whether the news goes with the trend", () => {
    expect(momentumOf(-3.5)).toBe("down");
    expect(momentumOf(1.2)).toBe("flat");
    expect(agreement("YES", "down")).toBe("against-the-trend");
    expect(agreement("NO", "down")).toBe("agrees");
    expect(agreement("ABSTAIN", "up")).toBe("abstained");
  });
  it("builds a market block and notes that CMC's DEX API skips Hedera", async () => {
    const { cmc } = fakeCmc({
      [CMC_ENDPOINTS.quotesLatest]: () => ({ "4642": quote() }),
      [CMC_ENDPOINTS.info]: () => ({
        "4642": {
          id: 4642,
          name: "Hedera",
          symbol: "HBAR",
          category: "coin",
          tags: ["dag"],
          contract_address: [
            {
              contract_address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
              platform: { name: "Hedera Hashgraph" },
            },
          ],
        },
      }),
    });
    const notes: string[] = [];
    const m = await marketBlock(cmc, 4642, now, notes);
    expect(m).toMatchObject({
      cmcId: 4642,
      rank: 31,
      priceUsd: 0.0484,
      category: "coin",
      dexPairs: [],
      flags: [],
    });
    expect(notes[0]).toMatch(/DEX API does not cover Hedera/);
  });
});
