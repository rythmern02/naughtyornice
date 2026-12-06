import {
  PqAttestMessage,
  PqKeyMessage,
  pqLineHash,
  verifyPqAttest,
  verifyPqKey,
} from "@non/shared";
import type { Hex } from "viem";

/** One message from an elf's decisions topic, as Mirror Node delivers it (chunks joined). */
export interface TopicEntry {
  consensusTimestamp: string;
  body: string;
}

/** "1796410000.123456789" -> 1796410000 */
const seconds = (ts: string) => Number(ts.split(".")[0]);

export interface QuantumEvidence {
  /** Elves with a valid ML-DSA key registered before the trip. */
  keyed: Set<string>;
  /** Per elf: line hashes covered by a valid attestation that reached consensus before `windowTo`. */
  attested: Map<string, Set<Hex>>;
  /** Fleet elves with no usable key: their classical key no longer proves who they are. */
  unsafe: string[];
}

/**
 * What the post-quantum books prove once the canary has tripped (docs/POST_QUANTUM.md):
 * - a PQ_KEY counts only if it reached consensus strictly before `trippedAt` (until then the
 *   decisions topic's classical submit key vouches for it), names the elf, and proves possession;
 *   the elf's first such key is its key;
 * - a PQ_ATTEST counts if it names the elf, verifies with that key, and reached consensus before
 *   the end of the judged window.
 */
export function quantumEvidence(opts: {
  trippedAt: number;
  windowTo: string;
  elves: Array<{ elf: string; decisions: TopicEntry[] }>;
}): QuantumEvidence {
  const keyed = new Set<string>();
  const attested = new Map<string, Set<Hex>>();
  const unsafe: string[] = [];
  for (const { elf, decisions } of opts.elves) {
    const ordered = [...decisions].sort((a, b) =>
      a.consensusTimestamp < b.consensusTimestamp ? -1 : 1,
    );
    let pub: Uint8Array | null = null;
    for (const m of ordered) {
      if (seconds(m.consensusTimestamp) >= opts.trippedAt) break;
      const k = PqKeyMessage.safeParse(parse(m.body));
      if (!k.success || k.data.elf !== elf) continue;
      pub = verifyPqKey(k.data);
      if (pub) break;
    }
    const hashes = new Set<Hex>();
    if (pub) {
      keyed.add(elf);
      for (const m of ordered) {
        if (m.consensusTimestamp >= opts.windowTo) break;
        const a = PqAttestMessage.safeParse(parse(m.body));
        if (!a.success || a.data.elf !== elf || !verifyPqAttest(a.data, pub)) continue;
        for (const h of a.data.lines) hashes.add(h.toLowerCase() as Hex);
      }
    } else unsafe.push(elf);
    attested.set(elf, hashes);
  }
  return { keyed, attested, unsafe: unsafe.sort() };
}

/**
 * Does a REVENUE line still count? Before the trip, always. From the trip on, only if the elf's
 * ML-DSA key attested this exact line (its classical signature included).
 */
export function revenueCounts(opts: {
  line: Record<string, unknown>;
  lineConsensus: string;
  trippedAt: number;
  evidence: QuantumEvidence;
}): boolean {
  if (seconds(opts.lineConsensus) < opts.trippedAt) return true;
  const elf = String(opts.line.elf);
  return opts.evidence.attested.get(elf)?.has(pqLineHash(opts.line).toLowerCase() as Hex) ?? false;
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
