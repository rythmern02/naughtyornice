import { z } from "zod";
import { ELVES_PARENT, TOKEN_DECIMALS } from "./constants.js";

/** Hedera entity ID in shard.realm.num form, e.g. 0.0.429274. */
export const HederaEntityId = z.string().regex(/^\d+\.\d+\.\d+$/, "expected shard.realm.num");

/** Hedera transaction ID as printed by the SDK: payer@seconds.nanos (nanos 9 digits). */
export const HederaTxId = z
  .string()
  .regex(/^\d+\.\d+\.\d+@\d+\.\d{9}$/, "expected 0.0.N@seconds.nanoseconds");

/** Convert an SDK transaction ID to the Mirror Node REST form (0.0.N-seconds-nanos). */
export function toMirrorTxId(txId: string): string {
  const parsed = HederaTxId.parse(txId);
  const [payer, ts] = parsed.split("@") as [string, string];
  return `${payer}-${ts.replace(".", "-")}`;
}

export const Hex32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected lowercase 0x-prefixed 32-byte hex");
export const EvmAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 20-byte hex address");
export const EvmTxHash = Hex32;
/** 65-byte secp256k1 signature, lowercase hex. */
export const Signature = z.string().regex(/^0x[0-9a-f]{130}$/, "expected 65-byte hex signature");

/** Non-negative decimal string with at most `dp` fractional digits and no exponent. */
export function decimalString(dp: number) {
  return z
    .string()
    .regex(new RegExp(`^(0|[1-9]\\d*)(\\.\\d{1,${dp}})?$`), `expected decimal with <= ${dp} dp`);
}

/** Amount string with exactly the token's decimals (e.g. "0.050000" for USDC), as in the PRD example. */
export function exactAmount(token: keyof typeof TOKEN_DECIMALS) {
  const dp = TOKEN_DECIMALS[token];
  return z.string().regex(new RegExp(`^(0|[1-9]\\d*)\\.\\d{${dp}}$`), `expected exactly ${dp} dp`);
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

/** Any normalised (lowercase ASCII) ENS name with at least two labels. */
export const EnsName = z
  .string()
  .regex(new RegExp(`^${LABEL}(?:\\.${LABEL})+$`), "expected lowercase dotted ENS name");

/** A living elf's name: <label>.elves.naughtyornice.eth */
export const ElfName = z
  .string()
  .regex(
    new RegExp(`^${LABEL}\\.${ELVES_PARENT.replaceAll(".", "\\.")}$`),
    `expected <label>.${ELVES_PARENT}`,
  );

export const Epoch = z.number().int().nonnegative();
