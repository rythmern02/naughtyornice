import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Inference models an elf may use. A genome's `model` gene is one entry's id
 * ("<supplier-id>:<model>"). In low-balance mode the elf switches to the cheapest entry
 * from the same supplier (ties: "small" tier first, then id order), per the PRD runtime rules.
 */
export const ModelEntry = z
  .object({
    id: z.string(),
    supplier: z.string(),
    model: z.string(),
    tier: z.enum(["small", "medium", "large"]),
    priceAtomic: z.string().regex(/^[1-9]\d*$/),
  })
  .strict()
  .refine((m) => m.id === `${m.supplier}:${m.model}`, "id must be <supplier>:<model>");
export type ModelEntry = z.infer<typeof ModelEntry>;

const TIER_ORDER = { small: 0, medium: 1, large: 2 } as const;

export class ModelRegistry {
  private readonly byId: Map<string, ModelEntry>;

  constructor(entries: ModelEntry[]) {
    this.byId = new Map(entries.map((e) => [e.id, e]));
  }

  static load(path: string): ModelRegistry {
    return new ModelRegistry(z.array(ModelEntry).parse(JSON.parse(readFileSync(path, "utf8"))));
  }

  get(id: string): ModelEntry {
    const m = this.byId.get(id);
    if (!m) throw new Error(`model ${id} is not in the model registry`);
    return m;
  }

  /** Cheapest model sold by the same supplier as `id`. */
  cheapestLike(id: string): ModelEntry {
    const base = this.get(id);
    const same = [...this.byId.values()].filter((m) => m.supplier === base.supplier);
    same.sort(
      (a, b) =>
        Number(BigInt(a.priceAtomic) - BigInt(b.priceAtomic)) ||
        TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
        (a.id < b.id ? -1 : 1),
    );
    return same[0] as ModelEntry;
  }
}
