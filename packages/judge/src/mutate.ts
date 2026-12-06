import { fromAtomic, Genome, toAtomic } from "@non/shared";
import { expMicro, type Rng } from "./rng.js";

export interface SupplierInfo {
  id: string;
  provides: string;
  /** Per-call price cap, atomic USDC. */
  maxAmount: string;
}
export interface ModelInfo {
  id: string;
  supplier: string;
}

/** PRD § Selection engine → Mutation. */
export const MUTATION = {
  geneChanceBp: 3_000, // each gene mutates with probability 0.3
  priceSigmaMicro: 150_000n, // log-normal sigma 0.15
  priceMinFactor: 500_000n, // clip to [0.5x, 2x] of the parent price
  priceMaxFactor: 2_000_000n,
  floorStepBp: 500, // floor margin moves by +-0.05
  floorMinBp: 500,
  floorMaxBp: 5_000,
  /** The crypto gene flips (classical <-> hybrid) with probability 0.2. Drawn last. */
  cryptoFlipBp: 2_000,
} as const;

/**
 * A child genome from its parent: price (log-normal), one supplier swapped for another provider of
 * the same input, model (another registered model), floor margin (+-0.05). The service, pay_in and
 * prompt variant are inherited. The crypto gene (docs/POST_QUANTUM.md) flips between classical
 * and hybrid. max_input_spend_per_call is recomputed to cover the suppliers.
 */
export function mutate(
  parent: Genome,
  rng: Rng,
  registry: { suppliers: SupplierInfo[]; models: ModelInfo[] },
): Genome {
  const child: Genome = structuredClone(parent);

  if (rng.chance(MUTATION.geneChanceBp)) {
    const p = toAtomic(parent.price_usdc, 6);
    const z = rng.normalMicro();
    const factor = expMicro((z * MUTATION.priceSigmaMicro) / 1_000_000n); // 1e18 fixed point
    const lo = (p * MUTATION.priceMinFactor) / 1_000_000n;
    const hi = (p * MUTATION.priceMaxFactor) / 1_000_000n;
    let next = (p * factor) / 10n ** 18n;
    next = next < lo ? lo : next > hi ? hi : next;
    child.price_usdc = trimDecimal(fromAtomic(next > 0n ? next : 1n, 6));
  }

  if (rng.chance(MUTATION.geneChanceBp) && parent.suppliers.length > 0) {
    const i = rng.below(parent.suppliers.length);
    const current = registry.suppliers.find((s) => s.id === parent.suppliers[i]);
    const alternatives = registry.suppliers
      .filter((s) => current && s.provides === current.provides && !parent.suppliers.includes(s.id))
      .map((s) => s.id)
      .sort();
    if (alternatives.length > 0)
      child.suppliers[i] = alternatives[rng.below(alternatives.length)] as string;
  }

  if (rng.chance(MUTATION.geneChanceBp)) {
    const others = registry.models
      .map((m) => m.id)
      .filter((id) => id !== parent.model)
      .sort();
    if (others.length > 0) child.model = others[rng.below(others.length)] as string;
  }

  if (rng.chance(MUTATION.geneChanceBp)) {
    const bp = Math.round(Number(parent.floor_margin) * 10_000);
    const step = rng.below(2) === 0 ? -MUTATION.floorStepBp : MUTATION.floorStepBp;
    const next = Math.min(MUTATION.floorMaxBp, Math.max(MUTATION.floorMinBp, bp + step));
    child.floor_margin = trimDecimal((next / 10_000).toFixed(4));
  }

  // Drawn after every other gene, so adding it changed no earlier draw.
  if (rng.chance(MUTATION.cryptoFlipBp)) {
    child.crypto = (parent.crypto ?? "classical") === "hybrid" ? "classical" : "hybrid";
  }

  const caps = child.suppliers.map((id) =>
    BigInt(registry.suppliers.find((s) => s.id === id)?.maxAmount ?? "0"),
  );
  const model = registry.models.find((m) => m.id === child.model);
  const inferenceCap = BigInt(
    registry.suppliers.find((s) => s.id === model?.supplier)?.maxAmount ?? "0",
  );
  const need = [...caps, inferenceCap].reduce((m, c) => (c > m ? c : m), 0n);
  if (need > toAtomic(child.max_input_spend_per_call, 6)) {
    child.max_input_spend_per_call = trimDecimal(fromAtomic(need, 6));
  }
  return Genome.parse(child);
}

function trimDecimal(s: string): string {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
