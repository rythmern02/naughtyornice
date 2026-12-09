import type { CmcClient } from "@non/shared";

/**
 * Santa's CoinMarketCap scorecard for news-to-signal elves.
 *
 * Each signal answers "will <asset> trade higher over the next 7 days?" with a lean and a confidence,
 * and (since the CMC integration) carries the CMC price at the time of the call. Seven days on,
 * Santa reads the price at `gradeAt` from /v2/cryptocurrency/quotes/historical and grades the call.
 * Revenue says whether buyers paid; this says whether they should have.
 */

export interface GradableSignal {
  elf: string;
  topic: string;
  asOf: string;
  lean: "YES" | "NO" | "ABSTAIN";
  confidence: number;
  cmcId: number;
  priceAtCallUsd: number;
}

export interface Grade {
  elf: string;
  topic: string;
  asOf: string;
  lean: GradableSignal["lean"];
  confidence: number;
  priceAtCallUsd: number;
  priceAtGradeUsd: number | null;
  gradedAt: string | null;
  movePct: number | null;
  /** final: 7 days passed and priced from CMC history. provisional: priced from the latest quote. */
  status: "final" | "provisional" | "abstained" | "no-price";
  outcome: "hit" | "miss" | null;
  /** (p(YES) - outcome)^2, outcome 1 if the price rose. Lower is better; 0.25 is a coin flip. */
  brier: number | null;
}

const WEEK_MS = 7 * 86_400_000;

/** Grade one call against a later price. Pure. */
export function gradeCall(
  s: GradableSignal,
  later: { price: number; timestamp: string } | null,
  final: boolean,
): Grade {
  const base = {
    elf: s.elf,
    topic: s.topic,
    asOf: s.asOf,
    lean: s.lean,
    confidence: s.confidence,
    priceAtCallUsd: s.priceAtCallUsd,
  };
  if (!later)
    return {
      ...base,
      priceAtGradeUsd: null,
      gradedAt: null,
      movePct: null,
      status: "no-price",
      outcome: null,
      brier: null,
    };
  const movePct = Math.round(((later.price - s.priceAtCallUsd) / s.priceAtCallUsd) * 10_000) / 100;
  const rose = later.price > s.priceAtCallUsd;
  if (s.lean === "ABSTAIN")
    return {
      ...base,
      priceAtGradeUsd: later.price,
      gradedAt: later.timestamp,
      movePct,
      status: "abstained",
      outcome: null,
      brier: null,
    };
  const pYes = s.lean === "YES" ? s.confidence : 1 - s.confidence;
  const brier = Math.round((pYes - (rose ? 1 : 0)) ** 2 * 10_000) / 10_000;
  return {
    ...base,
    priceAtGradeUsd: later.price,
    gradedAt: later.timestamp,
    movePct,
    status: final ? "final" : "provisional",
    outcome: (s.lean === "YES") === rose ? "hit" : "miss",
    brier,
  };
}

export interface ElfScore {
  elf: string;
  calls: number;
  graded: number;
  hits: number;
  hitRate: number | null;
  meanBrier: number | null;
}

/** Per-elf summary over final and provisional grades. Pure. */
export function scorecard(grades: Grade[]): ElfScore[] {
  const by = new Map<string, Grade[]>();
  for (const g of grades) by.set(g.elf, [...(by.get(g.elf) ?? []), g]);
  return [...by.entries()]
    .map(([elf, gs]) => {
      const graded = gs.filter((g) => g.outcome !== null);
      const hits = graded.filter((g) => g.outcome === "hit").length;
      const briers = graded.map((g) => g.brier as number);
      return {
        elf,
        calls: gs.length,
        graded: graded.length,
        hits,
        hitRate: graded.length ? Math.round((hits / graded.length) * 1000) / 1000 : null,
        meanBrier: briers.length
          ? Math.round((briers.reduce((a, b) => a + b, 0) / briers.length) * 10_000) / 10_000
          : null,
      };
    })
    .sort((a, b) => a.elf.localeCompare(b.elf));
}

/** Price each call with CMC: history once 7 days have passed, else the latest quote (provisional). */
export async function gradeWithCmc(
  cmc: CmcClient,
  signals: GradableSignal[],
  now: Date,
): Promise<Grade[]> {
  const out: Grade[] = [];
  for (const s of signals) {
    const due = new Date(Date.parse(s.asOf) + WEEK_MS);
    if (due <= now) {
      out.push(gradeCall(s, await cmc.priceAt(s.cmcId, due), true));
    } else {
      const q = await cmc.quoteById(s.cmcId);
      const p = q.quote.USD.price;
      out.push(
        gradeCall(
          s,
          p === null
            ? null
            : { price: p, timestamp: q.quote.USD.last_updated ?? now.toISOString() },
          false,
        ),
      );
    }
  }
  return out;
}

/** Pull a gradable signal out of a news-to-signal response body, or null if it has no CMC price. */
export function gradableFrom(elf: string, body: unknown): GradableSignal | null {
  const sig = (body as { signal?: Record<string, unknown> } | null)?.signal;
  const m = sig?.market as { cmcId?: number; priceAtCallUsd?: number } | null | undefined;
  if (!sig || !m?.cmcId || !m.priceAtCallUsd) return null;
  return {
    elf,
    topic: String(sig.topic),
    asOf: String(sig.asOf),
    lean: sig.lean as GradableSignal["lean"],
    confidence: Number(sig.confidence),
    cmcId: m.cmcId,
    priceAtCallUsd: m.priceAtCallUsd,
  };
}
