import { Genome, genomeHash } from "@non/shared";
import { describe, expect, it } from "vitest";
import { type ElfState, type JudgedLine, type JudgeInput, judge, RULES } from "../src/judge.js";
import { mutate } from "../src/mutate.js";
import { expMicro, Rng } from "../src/rng.js";

const genome = Genome.parse({
  v: 1,
  service: "token-brief",
  price_usdc: "0.05",
  model: "rhizo-inference:nvidia/nemotron-3-super-120b",
  prompt_variant: "risk-brief-v1",
  suppliers: ["vouch-price"],
  max_input_spend_per_call: "0.003",
  pay_in: "0x00010000020128140000000000000000000000000000000000068cda",
  floor_margin: "0.2",
});
const registry = {
  suppliers: [
    { id: "vouch-price", provides: "price", maxAmount: "3000" },
    { id: "other-price", provides: "price", maxAmount: "4000" },
    { id: "rhizo-inference", provides: "inference", maxAmount: "3000" },
  ],
  models: [
    { id: "rhizo-inference:nvidia/nemotron-3-super-120b", supplier: "rhizo-inference" },
    { id: "rhizo-inference:nvidia/nemotron-3.5-bolt", supplier: "rhizo-inference" },
  ],
};
const name = (l: string) => `${l}.elves.naughtyornice.eth`;
const elf = (label: string, over: Partial<ElfState> = {}): ElfState => ({
  elf: name(label),
  account: `0.0.${1000 + label.charCodeAt(0)}`,
  bornEpoch: 0,
  genome,
  prevNegative: false,
  capitalAtomic: 10_000_000n,
  balanceAtomic: 10_000_000n,
  ...over,
});
let n = 0;
const rev = (label: string, payer: string, amount: bigint): JudgedLine => ({
  type: "REVENUE",
  elf: name(label),
  counterparty: payer,
  amountAtomic: amount,
  hederaTxId: `0.0.1@1.${String(++n).padStart(9, "0")}`,
});
const cost = (label: string, to: string, amount: bigint): JudgedLine => ({
  ...rev(label, to, amount),
  type: "COST",
});
const input = (
  elves: ElfState[],
  lines: JudgedLine[],
  over: Partial<JudgeInput> = {},
): JudgeInput => ({
  epoch: 5,
  judgeVersion: "a".repeat(40),
  window: { from: "1796400000.000000000", to: "1796421600.000000000" },
  ledgerTopic: "0.0.11746835",
  elves,
  lines,
  excludedPayers: ["0.0.9999"],
  minCapitalAtomic: 250_000n,
  registry,
  ...over,
});
const four = ["alpha", "bravo", "charlie", "delta"].map((l) => elf(l));

describe("fitness", () => {
  it("F = (R - C) / K * min(1, D/3), in exact millionths", () => {
    const lines = [
      rev("alpha", "0.0.5", 400_000n),
      rev("alpha", "0.0.6", 300_000n),
      rev("alpha", "0.0.7", 300_000n),
      cost("alpha", "0.0.8", 200_000n),
    ];
    const v = judge(input(four, lines)).verdict.elves.find((e) => e.elf === name("alpha"));
    expect(v).toMatchObject({
      revenueExt: "1.000000",
      cost: "0.200000",
      capital: "10.000000",
      payers: 3,
      fitness: "0.080000",
    });
  });

  it("fewer than 3 outside payers scales fitness down", () => {
    const lines = [rev("alpha", "0.0.5", 500_000n), rev("alpha", "0.0.6", 500_000n)];
    expect(judge(input(four, lines)).verdict.elves[0]?.fitness).toBe("0.066666"); // 0.1 * 2/3, truncated
  });

  it("fleet, vault and builder payments are not outside revenue", () => {
    const lines = [
      rev("alpha", four[1]?.account as string, 1_000_000n),
      rev("alpha", "0.0.9999", 1_000_000n),
    ];
    const a = judge(input(four, lines)).verdict.elves[0];
    expect(a?.revenueExt).toBe("0.000000");
    expect(a?.flags).toEqual([`EXCLUDED_PAYER:${four[1]?.account}`, "EXCLUDED_PAYER:0.0.9999"]);
  });

  it("reciprocal flows count only above what the fleet paid that payer", () => {
    const lines = [rev("alpha", "0.0.5", 50_000n), cost("bravo", "0.0.5", 30_000n)];
    const out = judge(input(four, lines)).verdict.elves;
    expect(out[0]).toMatchObject({ revenueExt: "0.020000", flags: ["RECIPROCAL:0.0.5"] });
  });

  it("self-dealing never raises fitness (fuzz over reciprocal patterns)", () => {
    const rng = new Rng(`0x${"1".repeat(64)}`);
    for (let i = 0; i < 300; i++) {
      const honest = [
        rev("alpha", "0.0.5", BigInt(rng.below(1_000_000))),
        rev("alpha", "0.0.6", BigInt(rng.below(1_000_000))),
      ];
      const x = BigInt(rng.below(5_000_000));
      const payer = `0.0.${7 + rng.below(3)}`;
      // an elf pays a counterparty x (any elf), and that counterparty pays x back as "revenue"
      const washer = ["alpha", "bravo"][rng.below(2)] as string;
      const wash = [cost(washer, payer, x), rev("alpha", payer, x)];
      const f = (lines: JudgedLine[]) =>
        BigInt(judge(input(four, lines)).verdict.elves[0]?.fitness.replace(".", "") as string);
      expect(f([...honest, ...wash])).toBeLessThanOrEqual(f(honest));
    }
  });

  it("the verdict hash does not depend on input order", () => {
    const lines = [
      rev("alpha", "0.0.5", 1n),
      rev("bravo", "0.0.6", 2n),
      cost("charlie", "0.0.7", 3n),
    ];
    const a = judge(input(four, lines));
    const b = judge(input([...four].reverse(), [...lines].reverse()));
    expect(b.hash).toBe(a.hash);
  });
});

describe("verdicts and population", () => {
  it("newborns are immune; naughty needs two negative epochs or low capital; nice is top quartile with F>0 and D>=2", () => {
    const elves = [
      elf("alpha"),
      elf("bravo", { prevNegative: true }),
      elf("charlie"),
      elf("delta", { balanceAtomic: 100n }),
      elf("echo", { bornEpoch: 5, prevNegative: true }),
      elf("foxtrot"),
    ];
    const lines = [
      rev("alpha", "0.0.5", 900_000n),
      rev("alpha", "0.0.6", 900_000n),
      cost("bravo", "0.0.8", 1_000n),
      cost("charlie", "0.0.8", 1_000n),
      cost("echo", "0.0.8", 1_000n),
    ];
    const v = judge(input(elves, lines)).verdict;
    const by = Object.fromEntries(v.elves.map((e) => [e.elf.split(".")[0], e.verdict]));
    expect(by).toEqual({
      alpha: "NICE",
      bravo: "NAUGHTY",
      charlie: "NEUTRAL",
      delta: "NAUGHTY",
      echo: "NEWBORN",
      foxtrot: "NEUTRAL",
    });
    expect(v.prunes).toEqual([
      { elf: name("bravo"), reason: "NEGATIVE_FITNESS" },
      { elf: name("delta"), reason: "BELOW_MIN_CAPITAL" },
    ]);
  });

  it("never prunes below the minimum population; the best survive", () => {
    const elves = ["a1", "a2", "a3", "a4", "a5", "a6"].map((l) => elf(l, { prevNegative: true }));
    const lines = elves.map((e, i) =>
      cost(e.elf.split(".")[0] as string, "0.0.8", BigInt((i + 1) * 1000)),
    );
    const v = judge(input(elves, lines)).verdict;
    expect(v.elves.every((e) => e.verdict === "NAUGHTY")).toBe(true);
    expect(v.prunes.map((p) => p.elf)).toEqual([name("a6"), name("a5")]); // worst two
    expect(elves.length - v.prunes.length).toBe(RULES.minPopulation);
  });

  it("births fill free slots best first, two per parent, reproducibly", () => {
    const elves = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo",
      "foxtrot",
      "golf",
      "hotel",
      "india",
      "juliet",
    ].map((l) => elf(l));
    const lines = [
      ...["0.0.5", "0.0.6", "0.0.7"].map((p) => rev("alpha", p, 500_000n)),
      ...["0.0.5", "0.0.6"].map((p) => rev("bravo", p, 400_000n)),
      ...["0.0.5", "0.0.6"].map((p) => rev("charlie", p, 300_000n)),
    ];
    const a = judge(input(elves, lines));
    expect(a.children.map((c) => c.child)).toEqual([name("alpha-e5c0"), name("alpha-e5c1")]); // 12 - 10 = 2 slots
    const b = judge(input(elves, lines));
    expect(b.children.map((c) => genomeHash(c.genome))).toEqual(
      a.children.map((c) => genomeHash(c.genome)),
    );
    expect(a.verdict.births.map((x) => x.genomeHash)).toEqual(
      a.children.map((c) => genomeHash(c.genome)),
    );
  });
});

describe("mutation", () => {
  it("exp in fixed point", () => {
    expect(expMicro(0n)).toBe(10n ** 18n);
    expect(Number(expMicro(1_000_000n)) / 1e18).toBeCloseTo(Math.E, 12);
    expect(Number(expMicro(-150_000n)) / 1e18).toBeCloseTo(Math.exp(-0.15), 12);
  });

  it("children are valid genomes, price stays within [0.5x, 2x], suppliers stay same-kind", () => {
    const prices = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const g = mutate(genome, Rng.forChild(`0x${"2".repeat(64)}`, "p", i), registry);
      const p = Number(g.price_usdc);
      expect(p).toBeGreaterThanOrEqual(0.025);
      expect(p).toBeLessThanOrEqual(0.1);
      expect(["vouch-price", "other-price"]).toContain(g.suppliers[0]);
      expect(Number(g.max_input_spend_per_call) * 1e6).toBeGreaterThanOrEqual(
        g.suppliers[0] === "other-price" ? 4000 : 3000,
      );
      expect(g.service).toBe(genome.service);
      prices.add(g.price_usdc);
    }
    expect(prices.size).toBeGreaterThan(50); // it does mutate, about 30% of the time
  });
});

describe("quantum canary (docs/POST_QUANTUM.md)", () => {
  const CANARY = "0x00000000000000000000000000000000000c4a4a";
  const quantum = (unsafe: string[]) => ({
    canary: CANARY,
    trippedAt: 1_796_410_000,
    unsafe: unsafe.map(name),
  });
  const eight = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"].map(
    (l) => elf(l),
  );

  it("without a canary the verdict is unchanged (no quantum field, same hash)", () => {
    const lines = [rev("alpha", "0.0.5", 100_000n)];
    const a = judge(input(four, lines));
    expect("quantum" in a.verdict).toBe(false);
    expect(judge(input(four, lines, {})).hash).toBe(a.hash);
  });

  it("prunes elves without a pre-canary ML-DSA key, even newborns, never below the floor", () => {
    const elves = eight.map((e, i) => (i === 7 ? { ...e, bornEpoch: 5 } : e));
    const v = judge(
      input(elves, [], { quantum: quantum(["alpha", "bravo", "charlie", "delta", "hotel"]) }),
    ).verdict;
    expect(v.quantum).toEqual({ canary: CANARY, trippedAt: 1_796_410_000 });
    // 8 elves, floor 4: four of the five unsafe ones go, all for QUANTUM_UNSAFE
    expect(v.prunes).toHaveLength(4);
    expect(new Set(v.prunes.map((p) => p.reason))).toEqual(new Set(["QUANTUM_UNSAFE"]));
    const by = Object.fromEntries(v.elves.map((e) => [e.elf.split(".")[0], e]));
    expect(by.hotel?.verdict).toBe("NAUGHTY"); // newborn, but unsafe
    expect(by.hotel?.flags).toContain("QUANTUM_UNSAFE");
    expect(by.echo?.verdict).toBe("NEUTRAL");
  });

  it("unsafe elves are pruned before merely unprofitable ones", () => {
    const elves = eight.map((e, i) => (i < 4 ? { ...e, prevNegative: true } : e));
    const lines = ["alpha", "bravo", "charlie", "delta"].map((l) => cost(l, "0.0.8", 900_000n));
    const v = judge(input(elves, lines, { quantum: quantum(["echo", "foxtrot"]) })).verdict;
    expect(new Set(v.prunes.slice(0, 2).map((p) => `${p.elf}:${p.reason}`))).toEqual(
      new Set([`${name("echo")}:QUANTUM_UNSAFE`, `${name("foxtrot")}:QUANTUM_UNSAFE`]),
    );
    expect(v.prunes).toHaveLength(4);
  });

  it("no births after the canary", () => {
    const elves = ["alpha", "bravo", "charlie", "delta", "echo"].map((l) => elf(l));
    const lines = ["0.0.5", "0.0.6", "0.0.7"].map((p) => rev("alpha", p, 500_000n));
    expect(judge(input(elves, lines)).children.length).toBeGreaterThan(0);
    expect(judge(input(elves, lines, { quantum: quantum([]) })).children).toEqual([]);
  });

  it("the crypto gene mutates both ways and keeps genomes valid", () => {
    const seen = { hybrid: 0, classical: 0 };
    for (let i = 0; i < 400; i++) {
      const g = mutate(genome, Rng.forChild(`0x${"3".repeat(64)}`, "p", i), registry);
      if (g.crypto === "hybrid") seen.hybrid += 1;
      const back = mutate(
        { ...genome, crypto: "hybrid" },
        Rng.forChild(`0x${"3".repeat(64)}`, "q", i),
        registry,
      );
      if (back.crypto === "classical") seen.classical += 1;
      expect(Genome.safeParse(g).success).toBe(true);
    }
    // about 20% each way
    expect(seen.hybrid).toBeGreaterThan(50);
    expect(seen.hybrid).toBeLessThan(130);
    expect(seen.classical).toBeGreaterThan(50);
  });
});
