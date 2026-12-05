import { readFileSync } from "node:fs";
import { HederaEntityId } from "@non/shared";
import { z } from "zod";

/**
 * Registered suppliers: real external x402 sellers an elf may pay. The policy layer only allows
 * payments to a supplier's `payTo`, in its `asset`, up to its `maxAmount` (atomic units).
 * Entries come from the facilitator discovery listing (see `source`) and are reviewed by a human
 * before being added; the file is the "registered suppliers" allowlist of the PRD.
 */
export const Supplier = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,127}$/),
    name: z.string(),
    ens: z.string().nullable(),
    provides: z.enum(["price", "inference", "fact-check", "news", "quote"]),
    url: z.url(),
    method: z.enum(["GET", "POST"]),
    network: z.string(),
    payTo: HederaEntityId,
    asset: z.string().regex(/^0\.0\.\d+$/),
    maxAmount: z.string().regex(/^[1-9]\d*$/),
    source: z.string(),
  })
  .strict();
export type Supplier = z.infer<typeof Supplier>;

export const SupplierRegistry = z.array(Supplier).superRefine((list, ctx) => {
  const ids = new Set<string>();
  for (const [i, s] of list.entries()) {
    if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: "duplicate id" });
    ids.add(s.id);
  }
});

export function loadSuppliers(path: string): Map<string, Supplier> {
  const list = SupplierRegistry.parse(JSON.parse(readFileSync(path, "utf8")));
  return new Map(list.map((s) => [s.id, s]));
}
