import {
  canonicalHash,
  type ElfVerdict,
  type EpochVerdictMessage,
  EpochVerdictMessage as EpochVerdictSchema,
  fromAtomic,
  type Genome,
  genomeHash,
} from "@non/shared";
import type { Hex } from "viem";
import { type ModelInfo, mutate, type SupplierInfo } from "./mutate.js";
import { Rng } from "./rng.js";

/** PRD § Selection engine. */
export const RULES = {
  minPopulation: 4,
  maxPopulation: 12,
  maxChildrenPerParent: 2,
  /** D below this scales fitness down: min(1, D / 3). */
  payerTarget: 3n,
  /** Nice needs at least this many distinct outside payers. */
  niceMinPayers: 2,
  /** Fitness is carried in millionths. */
  scale: 1_000_000n,
} as const;

/** One reconciled (Mirror-matched) ledger line in the judged window, USDC only. */
export interface JudgedLine {
  type: "REVENUE" | "COST";
  elf: string;
  counterparty: string;
  amountAtomic: bigint;
  hederaTxId: string;
}

export interface ElfState {
  elf: string;
  account: string;
  bornEpoch: number;
  genome: Genome;
  /** Was F < 0 in the previous epoch? */
  prevNegative: boolean;
  /** K: average USDC working capital over the epoch (atomic). */
  capitalAtomic: bigint;
  /** Balance at close (atomic USDC). */
  balanceAtomic: bigint;
}

export interface JudgeInput {
  epoch: number;
  judgeVersion: string;
  window: { from: string; to: string };
  ledgerTopic: string;
  elves: ElfState[];
  /** Matched lines only; unmatched lines never count and arrive as per-elf flags. */
  lines: JudgedLine[];
  flags?: Record<string, string[]>;
  /** Accounts whose payments are not outside revenue: vault, builder allowlist (fleet is added). */
  excludedPayers: string[];
  minCapitalAtomic: bigint;
  registry: { suppliers: SupplierInfo[]; models: ModelInfo[] };
  /**
   * Set once the quantum canary tripped before the window's end (docs/POST_QUANTUM.md). The CLI
   * has already dropped REVENUE lines after `trippedAt` that no valid ML-DSA attestation covers.
   * `unsafe`: elves with no ML-DSA key registered before the trip; their classical key no longer
   * proves who they are.
   */
  quantum?: { canary: string; trippedAt: number; unsafe: string[] };
}

export interface JudgeOutput {
  verdict: EpochVerdictMessage;
  /** Hash of the verdict with births empty: the mutation entropy (PRD: "epochVerdictHash"). */
  scoresHash: Hex;
  hash: Hex;
  children: Array<{ parent: string; childIndex: number; child: string; genome: Genome }>;
}

const labelOf = (name: string) => name.split(".")[0] as string;
const parentOf = (name: string) => name.slice(name.indexOf(".") + 1);
const usdc = (a: bigint) => fromAtomic(a < 0n ? 0n : a, 6);

/** Signed fixed-point (millionths) to a decimal string with 6 dp. */
function signedMicro(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? "-" : ""}${a / RULES.scale}.${(a % RULES.scale).toString().padStart(6, "0")}`;
}

/** Rank: higher fitness first, ties by name, so the order is total and reproducible. */
const byFitness = (a: { f: bigint; elf: string }, b: { f: bigint; elf: string }) =>
  a.f === b.f ? (a.elf < b.elf ? -1 : 1) : a.f > b.f ? -1 : 1;

/**
 * The Santa judge: pure, deterministic arithmetic over reconciled ledger data.
 * F = (R_ext - C) / K * min(1, D / 3) for a profit; (R_ext - C) / K for a loss. Integer millionths,
 * truncated toward zero.
 */
export function judge(inputArg: JudgeInput): JudgeOutput {
  let input = inputArg;
  // Canonical order, so the verdict (and its hash) never depends on input order.
  input = { ...input, elves: [...input.elves].sort((a, b) => (a.elf < b.elf ? -1 : 1)) };
  const fleetAccounts = new Set(input.elves.map((e) => e.account));
  const excluded = new Set([...input.excludedPayers, ...fleetAccounts]);
  const flags = new Map<string, string[]>(
    input.elves.map((e) => [e.elf, [...(input.flags?.[e.elf] ?? [])]]),
  );

  // What the fleet paid each outside counterparty this epoch (for the reciprocal rule).
  const fleetPaid = new Map<string, bigint>();
  for (const l of input.lines) {
    if (l.type === "COST")
      fleetPaid.set(l.counterparty, (fleetPaid.get(l.counterparty) ?? 0n) + l.amountAtomic);
  }
  // Fleet-wide revenue per outside payer, and each elf's share of it.
  const revByPayer = new Map<string, bigint>();
  const revByElfPayer = new Map<string, Map<string, bigint>>();
  for (const l of input.lines) {
    if (l.type !== "REVENUE") continue;
    if (excluded.has(l.counterparty)) {
      flags.get(l.elf)?.push(`EXCLUDED_PAYER:${l.counterparty}`);
      continue;
    }
    revByPayer.set(l.counterparty, (revByPayer.get(l.counterparty) ?? 0n) + l.amountAtomic);
    const m = revByElfPayer.get(l.elf) ?? new Map<string, bigint>();
    m.set(l.counterparty, (m.get(l.counterparty) ?? 0n) + l.amountAtomic);
    revByElfPayer.set(l.elf, m);
  }

  const scored = input.elves.map((e) => {
    let revenue = 0n;
    let payers = 0;
    const mine = [...(revByElfPayer.get(e.elf) ?? new Map<string, bigint>())].sort((a, b) =>
      a[0] < b[0] ? -1 : 1,
    );
    for (const [payer, amount] of mine) {
      const total = revByPayer.get(payer) ?? 0n;
      const paidBack = fleetPaid.get(payer) ?? 0n;
      const countedTotal = total > paidBack ? total - paidBack : 0n;
      // reciprocal flows count only above what the fleet paid this payer, shared pro rata
      const counted = total === 0n ? 0n : (amount * countedTotal) / total;
      if (counted < amount) flags.get(e.elf)?.push(`RECIPROCAL:${payer}`);
      revenue += counted;
      if (counted > 0n) payers += 1;
    }
    const cost = input.lines
      .filter((l) => l.type === "COST" && l.elf === e.elf)
      .reduce((s, l) => s + l.amountAtomic, 0n);
    const k = e.capitalAtomic > 0n ? e.capitalAtomic : 1n;
    const d = BigInt(payers) < RULES.payerTarget ? BigInt(payers) : RULES.payerTarget;
    // min(1, D/3) damps profit only: applied to a loss it would let an elf with no customers
    // (D = 0) score 0 and never turn naughty. Losses count in full. (Interpretation of the PRD.)
    const profit = revenue - cost;
    const f =
      profit > 0n
        ? (profit * RULES.scale * d) / (k * RULES.payerTarget)
        : (profit * RULES.scale) / k;
    const age = input.epoch - e.bornEpoch + 1;
    return { e, elf: e.elf, revenue, cost, payers, f, age };
  });

  // Verdicts
  const judged = scored.filter((s) => s.age > 1);
  const unsafe = new Set(input.quantum?.unsafe ?? []);
  for (const elf of unsafe) flags.get(elf)?.push("QUANTUM_UNSAFE");
  const naughty = new Set([
    ...judged
      .filter((s) => (s.f < 0n && s.e.prevNegative) || s.e.balanceAtomic < input.minCapitalAtomic)
      .map((s) => s.elf),
    // after the canary, an elf that cannot prove its identity is naughty at any age
    ...scored.filter((s) => unsafe.has(s.elf)).map((s) => s.elf),
  ]);
  const quartile = Math.ceil(scored.length / 4);
  const ranked = [...scored].sort(byFitness);
  const nice = new Set(
    ranked
      .slice(0, quartile)
      .filter(
        (s) => s.age > 1 && !naughty.has(s.elf) && s.f > 0n && s.payers >= RULES.niceMinPayers,
      )
      .map((s) => s.elf),
  );
  const verdictOf = (s: (typeof scored)[number]): ElfVerdict["verdict"] =>
    naughty.has(s.elf) && (s.age > 1 || unsafe.has(s.elf))
      ? "NAUGHTY"
      : s.age <= 1
        ? "NEWBORN"
        : nice.has(s.elf)
          ? "NICE"
          : "NEUTRAL";

  // Prunes: worst first, never below the minimum population (if all are naughty, the best survive).
  const prunes: EpochVerdictMessage["prunes"] = [];
  // Quantum-unsafe elves go first: their accounts are presumed compromised.
  const naughtyWorstFirst = scored
    .filter((s) => naughty.has(s.elf))
    .sort(byFitness)
    .reverse()
    .sort((a, b) => Number(unsafe.has(b.elf)) - Number(unsafe.has(a.elf)));
  for (const s of naughtyWorstFirst) {
    if (scored.length - prunes.length <= RULES.minPopulation) break;
    prunes.push({
      elf: s.elf,
      reason: unsafe.has(s.elf)
        ? "QUANTUM_UNSAFE"
        : s.e.balanceAtomic < input.minCapitalAtomic
          ? "BELOW_MIN_CAPITAL"
          : "NEGATIVE_FITNESS",
    });
  }

  const elves: ElfVerdict[] = scored.map((s) => ({
    elf: s.elf,
    age: s.age,
    revenueExt: usdc(s.revenue),
    cost: usdc(s.cost),
    capital: usdc(s.e.capitalAtomic),
    payers: s.payers,
    fitness: signedMicro(s.f),
    verdict: verdictOf(s),
    flags: [...new Set(flags.get(s.elf) ?? [])].sort(),
  }));

  const base: EpochVerdictMessage = {
    v: 1,
    type: "EPOCH_VERDICT",
    epoch: input.epoch,
    judgeVersion: input.judgeVersion,
    window: input.window,
    ledgerTopic: input.ledgerTopic,
    ...(input.quantum && {
      quantum: { canary: input.quantum.canary, trippedAt: input.quantum.trippedAt },
    }),
    elves,
    prunes,
    births: [],
  };
  const scoresHash = canonicalHash(EpochVerdictSchema.parse(base));

  // Births: free slots from the nice list, best first, up to 2 children per parent. None after the
  // canary: a new elf's ML-DSA key could only be bound to it over classical keys, which no longer
  // prove anything (docs/POST_QUANTUM.md).
  let free = input.quantum ? 0 : RULES.maxPopulation - (scored.length - prunes.length);
  const children: JudgeOutput["children"] = [];
  const taken = new Set(scored.map((s) => s.elf));
  for (const s of ranked.filter((x) => nice.has(x.elf))) {
    for (let childIndex = 0; childIndex < RULES.maxChildrenPerParent && free > 0; childIndex++) {
      const genome = mutate(
        s.e.genome,
        Rng.forChild(scoresHash, s.elf, childIndex),
        input.registry,
      );
      const child = `${labelOf(s.elf)}-e${input.epoch}c${childIndex}.${parentOf(s.elf)}`;
      if (taken.has(child)) continue;
      taken.add(child);
      children.push({ parent: s.elf, childIndex, child, genome });
      free -= 1;
    }
  }
  const verdict = EpochVerdictSchema.parse({
    ...base,
    births: children.map((c) => ({
      parent: c.parent,
      childIndex: c.childIndex,
      child: c.child,
      genomeHash: genomeHash(c.genome),
    })),
  });
  return { verdict, scoresHash, hash: canonicalHash(verdict), children };
}
