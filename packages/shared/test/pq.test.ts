import { describe, expect, it } from "vitest";
import {
  Genome,
  genomeHash,
  makePqAttest,
  makePqKey,
  PqMessage,
  pqKeyHash,
  pqKeysFromSeed,
  pqLineHash,
  verifyPqAttest,
  verifyPqKey,
} from "../src/index.js";

const ELF = "tinsel.elves.naughtyornice.eth";
const keys = pqKeysFromSeed(`0x${"07".repeat(32)}`);
const other = pqKeysFromSeed(`0x${"08".repeat(32)}`);
const line = { v: 1, type: "REVENUE", elf: ELF, amount: "0.050000", sig: `0x${"ab".repeat(65)}` };

describe("post-quantum books", () => {
  it("keys are deterministic from the seed and sized per FIPS 204 ML-DSA-44", () => {
    expect(pqKeysFromSeed(`0x${"07".repeat(32)}`).publicKey).toEqual(keys.publicKey);
    expect(keys.publicKey.length).toBe(1312);
    expect(() => pqKeysFromSeed("0x1234")).toThrow(/32 bytes/);
  });

  it("a PQ_KEY proves possession of its key", () => {
    const m = makePqKey(ELF, keys);
    expect(PqMessage.parse(JSON.parse(JSON.stringify(m)))).toEqual(m);
    expect(verifyPqKey(m)).toEqual(keys.publicKey);
    // a key registered with someone else's proof is rejected
    const stolen = { ...makePqKey(ELF, keys), pop: makePqKey(ELF, other).pop };
    expect(verifyPqKey(stolen)).toBeNull();
    // the proof binds the elf's name
    expect(verifyPqKey({ ...m, elf: "holly.elves.naughtyornice.eth" })).toBeNull();
  });

  it("an attestation verifies only with its key and only for the lines it lists", () => {
    const h = pqLineHash(line);
    const a = makePqAttest(ELF, [h], keys);
    expect(a.key).toBe(pqKeyHash(keys.publicKey));
    expect(verifyPqAttest(a, keys.publicKey)).toBe(true);
    expect(verifyPqAttest(a, other.publicKey)).toBe(false);
    const forged = { ...a, lines: [pqLineHash({ ...line, amount: "5.000000" })] };
    expect(verifyPqAttest(forged, keys.publicKey)).toBe(false);
    expect(verifyPqAttest({ ...a, sig: "AAAA" }, keys.publicKey)).toBe(false);
  });

  it("the line hash covers the classical signature, so a re-signed line is a different line", () => {
    expect(pqLineHash(line)).not.toBe(pqLineHash({ ...line, sig: `0x${"cd".repeat(65)}` }));
  });

  it("the crypto gene is optional, so genesis genome hashes do not change", () => {
    const g = {
      v: 1,
      service: "token-brief",
      price_usdc: "0.05",
      model: "m",
      prompt_variant: "p",
      suppliers: [],
      max_input_spend_per_call: "0.003",
      pay_in: "0x00010000020128140000000000000000000000000000000000068cda",
      floor_margin: "0.2",
    } as const;
    const classical = Genome.parse(g);
    expect("crypto" in classical).toBe(false);
    expect(genomeHash(Genome.parse({ ...g, crypto: "hybrid" }))).not.toBe(genomeHash(classical));
    expect(() => Genome.parse({ ...g, crypto: "pq-only" })).toThrow();
  });
});
