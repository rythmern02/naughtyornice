import type { Hex } from "viem";
import { z } from "zod";
import { canonicalHash } from "./canonical.js";
import { SERVICES } from "./constants.js";
import { decodePaymentPreference } from "./erc7930.js";
import { decimalString } from "./primitives.js";

/** Registered-supplier id (fleet/suppliers.json). Real x402 sellers rarely have ENS names; see docs/DEVIATIONS. */
export const SupplierId = z.string().regex(/^[a-z0-9][a-z0-9.-]{0,127}$/);

/**
 * Genome v1 (PRD § Elf agent spec → Genome). Gene names match the PRD exactly.
 *
 * Encoding choices (all strings, so the canonical hash is portable):
 * - price_usdc, max_input_spend_per_call: USDC decimal strings, <= 6 dp.
 * - floor_margin: fraction in [0, 1) as a decimal string with <= 4 dp ("0.20" = 20%).
 * - model: an id from the inference model registry (defined in phase 1 behind one interface).
 * - pay_in: an ENSIP-31 payment-preference value (concatenated ERC-7930 addresses, hex).
 */
/** Values of the `crypto` gene. */
export const GENOME_CRYPTO = ["classical", "hybrid"] as const;

export const Genome = z
  .object({
    v: z.literal(1),
    service: z.enum(SERVICES),
    price_usdc: decimalString(6),
    model: z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,127}$/, "model id"),
    prompt_variant: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "prompt variant id"),
    suppliers: z.array(SupplierId).max(16),
    max_input_spend_per_call: decimalString(6),
    pay_in: z
      .string()
      .regex(/^0x([0-9a-f]{2})+$/, "ENSIP-31 hex value")
      .refine((v) => {
        try {
          return decodePaymentPreference(v as Hex).length > 0;
        } catch {
          return false;
        }
      }, "pay_in must be a non-empty, well-formed ENSIP-31 payment preference"),
    floor_margin: z
      .string()
      .regex(/^0(\.\d{1,4})?$/, "floor_margin must be a fraction in [0, 1) with <= 4 dp"),
    /**
     * Signature scheme for the elf's books (docs/POST_QUANTUM.md). Absent means classical (ECDSA
     * only), so genesis genomes and their hashes are unchanged. "hybrid" adds ML-DSA-44
     * attestations: more HCS bytes per epoch, but the elf's revenue still counts after the
     * quantum canary trips. Not in the PRD's gene list (docs/DEVIATIONS.md).
     */
    crypto: z.enum(GENOME_CRYPTO).optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (Number(g.price_usdc) <= 0) {
      ctx.addIssue({ code: "custom", path: ["price_usdc"], message: "price must be > 0" });
    }
    if (new Set(g.suppliers).size !== g.suppliers.length) {
      ctx.addIssue({ code: "custom", path: ["suppliers"], message: "duplicate supplier" });
    }
  });
export type Genome = z.infer<typeof Genome>;

/** The hash pinned in ENS (`non.genome`) and in BIRTH messages. */
export function genomeHash(genome: Genome): Hex {
  return canonicalHash(Genome.parse(genome));
}
