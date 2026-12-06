import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { type Hex, keccak256, toHex } from "viem";
import { z } from "zod";
import { canonicalHash, canonicalJson } from "./canonical.js";
import { ElfName, Hex32 } from "./primitives.js";

/**
 * Post-quantum books (docs/POST_QUANTUM.md).
 *
 * Hedera accounts and HCS submit keys are ECDSA or Ed25519, which Shor's algorithm breaks. An elf
 * whose genome says `crypto: "hybrid"` therefore also holds an ML-DSA-44 key (FIPS 204), from a
 * seed that is independent of its ECDSA key, and uses it for two messages on its own decisions
 * topic:
 *   PQ_KEY     registers the public key, with a proof of possession. Its authenticity comes from
 *              the topic's submit key (the elf's classical key), so it only counts if it reached
 *              consensus BEFORE the quantum canary tripped.
 *   PQ_ATTEST  signs the hashes of the elf's recent ledger lines. After the canary trips, only
 *              attested REVENUE lines are credited to the elf.
 */
export const PQ_ALG = "ML-DSA-44" as const;
/** FIPS 204 context string: these signatures mean nothing outside this protocol. */
const CONTEXT = new TextEncoder().encode("naughtyornice/pq/v1");
const b64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, "base64");

export const PqKeyMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("PQ_KEY"),
    elf: ElfName,
    alg: z.literal(PQ_ALG),
    /** ML-DSA-44 public key, base64 (1312 bytes). */
    pub: b64,
    /** Proof of possession: ML-DSA signature over the message without `pop`. */
    pop: b64,
  })
  .strict();
export type PqKeyMessage = z.infer<typeof PqKeyMessage>;

export const PqAttestMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("PQ_ATTEST"),
    elf: ElfName,
    alg: z.literal(PQ_ALG),
    /** keccak256 of the public key that signed. */
    key: Hex32,
    /** pqLineHash of each attested ledger line. */
    lines: z.array(Hex32).min(1).max(32),
    /** ML-DSA signature over the message without `sig`, base64 (2420 bytes). */
    sig: b64,
  })
  .strict();
export type PqAttestMessage = z.infer<typeof PqAttestMessage>;

export const PqMessage = z.union([PqKeyMessage, PqAttestMessage]);
export type PqMessage = z.infer<typeof PqMessage>;

export interface PqKeys {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

const toB64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const bytesOf = (m: unknown) => new TextEncoder().encode(canonicalJson(m as never));

/** ML-DSA-44 keys from a 32-byte secret seed (keep it apart from the elf's ECDSA key). */
export function pqKeysFromSeed(seed: Hex): PqKeys {
  const bytes = Buffer.from(seed.replace(/^0x/, ""), "hex");
  if (bytes.length !== 32) throw new Error("PQ seed must be 32 bytes");
  return ml_dsa44.keygen(new Uint8Array(bytes));
}

export const pqKeyHash = (publicKey: Uint8Array): Hex => keccak256(toHex(publicKey));

/** The hash an attestation lists for a ledger line: the canonical hash of the signed line. */
export const pqLineHash = (line: Record<string, unknown>): Hex => canonicalHash(line as never);

const sign = (msg: unknown, keys: PqKeys) =>
  toB64(ml_dsa44.sign(bytesOf(msg), keys.secretKey, { context: CONTEXT, extraEntropy: false }));
const verify = (sig: string, msg: unknown, pub: Uint8Array) => {
  try {
    return ml_dsa44.verify(fromB64(sig), bytesOf(msg), pub, { context: CONTEXT });
  } catch {
    return false;
  }
};

export function makePqKey(elf: string, keys: PqKeys): PqKeyMessage {
  const body = { v: 1, type: "PQ_KEY", elf, alg: PQ_ALG, pub: toB64(keys.publicKey) } as const;
  return PqKeyMessage.parse({ ...body, pop: sign(body, keys) });
}

export function makePqAttest(elf: string, lines: Hex[], keys: PqKeys): PqAttestMessage {
  const body = {
    v: 1,
    type: "PQ_ATTEST",
    elf,
    alg: PQ_ALG,
    key: pqKeyHash(keys.publicKey),
    lines,
  } as const;
  return PqAttestMessage.parse({ ...body, sig: sign(body, keys) });
}

/** The public key a valid PQ_KEY registers, or null if its proof of possession fails. */
export function verifyPqKey(m: PqKeyMessage): Uint8Array | null {
  const { pop, ...body } = m;
  const pub = fromB64(m.pub);
  if (pub.length !== ml_dsa44.lengths.publicKey) return null;
  return verify(pop, body, pub) ? pub : null;
}

/** Does this attestation carry a valid signature by `pub`? */
export function verifyPqAttest(m: PqAttestMessage, pub: Uint8Array): boolean {
  if (m.key.toLowerCase() !== pqKeyHash(pub).toLowerCase()) return false;
  const { sig, ...body } = m;
  return verify(sig, body, pub);
}
