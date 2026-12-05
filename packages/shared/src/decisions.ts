import { type Hex, recoverMessageAddress } from "viem";
import type { LocalAccount } from "viem/accounts";
import { z } from "zod";
import { canonicalHash, canonicalJson } from "./canonical.js";
import { SERVICES } from "./constants.js";
import { ElfName, Epoch, HederaTxId, Hex32, Signature } from "./primitives.js";

/** Why an input was bought, skipped or failed. Short codes keep a decision inside one HCS chunk. */
export const DECISION_REASONS = [
  "required", // core input for this service
  "optional", // optional input, bought in normal mode
  "low-balance", // skipped: elf is below its low-balance threshold
  "suspended", // skipped: supplier failed twice
  "not-applicable", // skipped: input does not apply to this request
  "supplier-error", // failed: supplier did not deliver or failed schema
  "policy-denied", // failed: deterministic policy refused to sign
  "deadline", // skipped: not enough of the job's time budget left
] as const;

export const DecisionInput = z
  .object({
    supplier: z.string().max(64),
    action: z.enum(["bought", "skipped", "failed"]),
    reason: z.enum(DECISION_REASONS),
    /** Payment tx when bought. Amount and category live on the matching COST line (same tx). */
    hederaTxId: HederaTxId.optional(),
  })
  .strict();
export type DecisionInput = z.infer<typeof DecisionInput>;

/**
 * One line per paid call on `non.decisions.<elf>` (PRD § Hedera spec → HCS topics): which inputs the
 * elf bought and why. Written only for paid calls, so outsiders cannot make an elf spend HCS fees.
 */
export const DecisionMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("DECISION"),
    elf: ElfName,
    epoch: Epoch,
    service: z.enum(SERVICES),
    requestHash: Hex32,
    /** keccak256 of the response bytes; null if the job failed (buyer not charged). */
    responseHash: Hex32.nullable(),
    /** Revenue settlement tx; null if the job failed. */
    revenueTxId: HederaTxId.nullable(),
    mode: z.enum(["normal", "low-balance"]),
    /** Model name used for this call (its supplier is listed in `inputs`); null if no inference. */
    model: z.string().max(64).nullable(),
    inputs: z.array(DecisionInput).max(4),
    sig: Signature,
  })
  .strict();
export type DecisionMessage = z.infer<typeof DecisionMessage>;

/** HCS splits messages above 1024 bytes into chunks; decisions must fit in one. */
export const HCS_CHUNK_BYTES = 1024;

function digest(m: Omit<DecisionMessage, "sig">): Hex {
  const { sig: _ignored, ...rest } = m as DecisionMessage;
  return canonicalHash(rest);
}

export async function signDecision(
  unsigned: Omit<DecisionMessage, "sig">,
  account: LocalAccount,
): Promise<DecisionMessage> {
  const sig = await account.signMessage({ message: { raw: digest(unsigned) } });
  const signed = DecisionMessage.parse({ ...unsigned, sig: sig.toLowerCase() });
  const bytes = new TextEncoder().encode(canonicalJson(signed)).length;
  if (bytes > HCS_CHUNK_BYTES)
    throw new Error(`decision is ${bytes} bytes; HCS chunk limit is ${HCS_CHUNK_BYTES}`);
  return signed;
}

export async function recoverDecisionSigner(m: DecisionMessage): Promise<Hex> {
  return recoverMessageAddress({ message: { raw: digest(m) }, signature: m.sig as Hex });
}
