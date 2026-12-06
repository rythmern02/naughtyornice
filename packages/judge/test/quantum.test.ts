import { makePqAttest, makePqKey, pqKeysFromSeed, pqLineHash } from "@non/shared";
import { describe, expect, it } from "vitest";
import { quantumEvidence, revenueCounts } from "../src/quantum.js";

const A = "alpha.elves.naughtyornice.eth";
const B = "bravo.elves.naughtyornice.eth";
const kA = pqKeysFromSeed(`0x${"0a".repeat(32)}`);
const kB = pqKeysFromSeed(`0x${"0b".repeat(32)}`);
const TRIP = 1_796_410_000;
const TO = "1796421600.000000000";
const line = (elf: string, n: number) => ({ v: 1, type: "REVENUE", elf, amount: "0.050000", n });
const at = (s: number, body: unknown) => ({
  consensusTimestamp: `${s}.000000000`,
  body: JSON.stringify(body),
});

describe("post-quantum evidence after the canary", () => {
  it("a key counts only if registered before the trip, with a valid proof, for that elf", () => {
    const ev = quantumEvidence({
      trippedAt: TRIP,
      windowTo: TO,
      elves: [
        { elf: A, decisions: [at(TRIP - 100, makePqKey(A, kA))] },
        // registered too late: after the trip anyone could have posted it
        { elf: B, decisions: [at(TRIP, makePqKey(B, kB))] },
      ],
    });
    expect([...ev.keyed]).toEqual([A]);
    expect(ev.unsafe).toEqual([B]);
  });

  it("a key registered under another elf's name, or with a forged proof, does not count", () => {
    const forged = { ...makePqKey(A, kA), pop: makePqKey(A, kB).pop };
    const ev = quantumEvidence({
      trippedAt: TRIP,
      windowTo: TO,
      elves: [{ elf: A, decisions: [at(1, makePqKey(B, kB)), at(2, forged), at(3, "not json")] }],
    });
    expect(ev.unsafe).toEqual([A]);
  });

  it("after the trip, revenue counts only when the elf's key attested that exact line", () => {
    const l1 = line(A, 1);
    const l2 = line(A, 2);
    const l3 = line(A, 3);
    const ev = quantumEvidence({
      trippedAt: TRIP,
      windowTo: TO,
      elves: [
        {
          elf: A,
          decisions: [
            at(TRIP - 100, makePqKey(A, kA)),
            at(TRIP + 50, makePqAttest(A, [pqLineHash(l1)], kA)),
            // signed by a key the elf never registered: ignored
            at(TRIP + 60, makePqAttest(A, [pqLineHash(l2)], kB)),
            // too late: after the window
            at(1_796_421_601, makePqAttest(A, [pqLineHash(l3)], kA)),
          ],
        },
      ],
    });
    const counts = (l: Record<string, unknown>, s: number) =>
      revenueCounts({ line: l, lineConsensus: `${s}.5`, trippedAt: TRIP, evidence: ev });
    expect(counts(l1, TRIP + 10)).toBe(true);
    expect(counts(l2, TRIP + 10)).toBe(false);
    expect(counts(l3, TRIP + 10)).toBe(false);
    // before the trip, classical lines still count
    expect(counts(l2, TRIP - 1)).toBe(true);
    // a tampered line is a different line
    expect(counts({ ...l1, amount: "9.000000" }, TRIP + 10)).toBe(false);
  });
});
