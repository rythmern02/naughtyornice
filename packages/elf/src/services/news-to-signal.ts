import { z } from "zod";
import { agreement, type MarketContext, marketContext } from "./market.js";
import type { PlannedInput, ServiceDef } from "./types.js";

/**
 * News-to-signal (PRD § Elf agent spec): a cited YES/NO lean with confidence on
 * "will <asset> trade higher over the next 7 days?". The lean and confidence come from the bought,
 * cited news signal by fixed rules; the model only writes the rationale from those headlines.
 * Topics are limited to what the registered news supplier covers.
 */
export const NEWS_TOPICS = ["HBAR", "BTC"] as const;
export const NewsInput = z.object({ topic: z.enum(NEWS_TOPICS) });
export type NewsInput = z.infer<typeof NewsInput>;

/** Fields we read from the vouch /v1/signal response (shape from a paid probe, 2026-12-05). */
export const NewsSignal = z.object({
  asset: z.string(),
  stance: z.enum(["bullish", "bearish", "neutral"]),
  confidence: z.number().min(0).max(1),
  agreementCount: z.number().int().nonnegative().optional(),
  totalVotes: z.number().int().nonnegative().optional(),
  headlines: z
    .array(
      z.object({
        title: z.string().max(400),
        link: z.url(),
        publishedAt: z.string(),
        headlineHash: z.string().optional(),
        feed: z.string().optional(),
      }),
    )
    .max(20),
});
export type NewsSignal = z.infer<typeof NewsSignal>;

export type Lean = "YES" | "NO" | "ABSTAIN";

/**
 * Fixed mapping from the supplier's stance: bullish → YES, bearish → NO. A neutral stance, or a
 * signal with no headlines to cite, is ABSTAIN with confidence 0: no lean without evidence.
 */
export function leanFrom(s: NewsSignal): { lean: Lean; confidence: number } {
  if (s.headlines.length === 0 || s.stance === "neutral") return { lean: "ABSTAIN", confidence: 0 };
  return {
    lean: s.stance === "bullish" ? "YES" : "NO",
    confidence: Math.round(s.confidence * 100) / 100,
  };
}

export const newsToSignalService: ServiceDef<NewsInput> = {
  name: "news-to-signal",
  path: "/news-to-signal",
  usage: `?topic=<${NEWS_TOPICS.join("|")}>`,
  description: "News-to-signal: cited YES/NO lean on 'higher in 7 days?' with confidence",
  parseInput(req) {
    const r = NewsInput.safeParse({
      topic: typeof req.query.topic === "string" ? req.query.topic.toUpperCase() : undefined,
    });
    return r.success
      ? { ok: true, input: r.data }
      : { ok: false, error: `topic must be one of ${NEWS_TOPICS.join(", ")}` };
  },
  plan(_input, env) {
    const p: PlannedInput[] = [];
    const news = env.supplier("news");
    if (news) p.push({ supplier: news, category: "input", optional: false });
    if (env.inference) p.push({ supplier: env.inference, category: "inference", optional: true });
    return p;
  },
  async run(input, job) {
    const bought = await job.buy(
      job.supplier("news"),
      { query: { asset: input.topic } },
      NewsSignal,
      { optional: false },
    );
    const signal = bought?.data as NewsSignal;
    const { lean, confidence } = leanFrom(signal);
    const citations = signal.headlines
      .slice(0, 5)
      .map((h, i) => ({ n: i + 1, title: h.title, link: h.link, publishedAt: h.publishedAt }));
    // CoinMarketCap market context. It never changes the lean; it records the price Santa grades
    // the call against and tells the buyer whether the news goes with or against the trend.
    let market: (MarketContext & { newsVsTrend: ReturnType<typeof agreement> }) | null = null;
    let marketNote: string | null = null;
    if (job.cmc) {
      try {
        const m = await marketContext(job.cmc, input.topic);
        market = { ...m, newsVsTrend: agreement(lean, m.momentum) };
      } catch (err) {
        marketNote = `CoinMarketCap unavailable: ${(err as Error).message.slice(0, 120)}`;
      }
    }
    const r = await job.infer(
      "Write a 2-sentence rationale for a fixed market lean, citing headlines as [n]. Use only the headlines and market figures given. The lean is fixed; do not change it. No advice.",
      JSON.stringify({
        question: `Will ${input.topic} trade higher over the next 7 days?`,
        lean,
        citations,
        market: market && {
          change24hPct: market.change24hPct,
          change7dPct: market.change7dPct,
          fearGreed: market.fearGreed,
          newsVsTrend: market.newsVsTrend,
        },
      }),
      { optional: true },
    );
    return {
      signal: {
        question: `Will ${input.topic} trade higher over the next 7 days?`,
        topic: input.topic,
        asOf: job.now.toISOString(),
        lean,
        confidence,
        basis: {
          supplierStance: signal.stance,
          agreement: signal.agreementCount ?? null,
          votes: signal.totalVotes ?? null,
        },
        citations,
        rationale: r?.text ?? null,
        market,
        ...(marketNote && { notes: [marketNote] }),
        /** Santa grades this call 7 days on with CMC /v2/cryptocurrency/quotes/historical. */
        gradeAt: market ? new Date(job.now.getTime() + 7 * 86_400_000).toISOString() : null,
      },
    };
  },
};
