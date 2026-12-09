import { describe, expect, it } from "vitest";
import { type GradableSignal, gradableFrom, gradeCall, scorecard } from "../src/cmc-grade.js";

const call = (over: Partial<GradableSignal> = {}): GradableSignal => ({
  elf: "mistle.elves.naughtyornice.eth",
  topic: "HBAR",
  asOf: "2026-12-02T17:00:00.000Z",
  lean: "YES",
  confidence: 0.7,
  cmcId: 4642,
  priceAtCallUsd: 0.05,
  ...over,
});
const later = (price: number) => ({ price, timestamp: "2026-12-09T17:00:00.000Z" });

describe("Santa's CMC grader", () => {
  it("scores a YES call that rose as a hit with a low Brier score", () => {
    const g = gradeCall(call(), later(0.055), true);
    expect(g).toMatchObject({ outcome: "hit", status: "final", movePct: 10, brier: 0.09 });
  });
  it("scores a YES call that fell as a miss", () => {
    const g = gradeCall(call(), later(0.048), true);
    expect(g).toMatchObject({ outcome: "miss", brier: 0.49, movePct: -4 });
  });
  it("scores a NO call against the same move", () => {
    expect(gradeCall(call({ lean: "NO" }), later(0.048), false)).toMatchObject({
      outcome: "hit",
      status: "provisional",
      brier: 0.09,
    });
  });
  it("does not grade an abstention, and says when there is no price", () => {
    expect(gradeCall(call({ lean: "ABSTAIN" }), later(0.06), true)).toMatchObject({
      status: "abstained",
      outcome: null,
    });
    expect(gradeCall(call(), null, true)).toMatchObject({ status: "no-price", outcome: null });
  });
  it("summarises per elf", () => {
    const s = scorecard([
      gradeCall(call(), later(0.055), true),
      gradeCall(call(), later(0.045), true),
      gradeCall(
        call({ elf: "jingle.elves.naughtyornice.eth", lean: "ABSTAIN" }),
        later(0.05),
        true,
      ),
    ]);
    expect(s).toEqual([
      {
        elf: "jingle.elves.naughtyornice.eth",
        calls: 1,
        graded: 0,
        hits: 0,
        hitRate: null,
        meanBrier: null,
      },
      {
        elf: "mistle.elves.naughtyornice.eth",
        calls: 2,
        graded: 2,
        hits: 1,
        hitRate: 0.5,
        meanBrier: 0.29,
      },
    ]);
  });
  it("reads a gradable call from a news-to-signal response, only when it has a CMC price", () => {
    const body = {
      signal: {
        topic: "HBAR",
        asOf: "2026-12-09T17:27:58.286Z",
        lean: "YES",
        confidence: 0.54,
        market: { cmcId: 4642, priceAtCallUsd: 0.0483 },
      },
    };
    expect(gradableFrom("mistle", body)).toEqual({
      elf: "mistle",
      topic: "HBAR",
      asOf: "2026-12-09T17:27:58.286Z",
      lean: "YES",
      confidence: 0.54,
      cmcId: 4642,
      priceAtCallUsd: 0.0483,
    });
    expect(gradableFrom("mistle", { signal: { ...body.signal, market: null } })).toBeNull();
  });
});
