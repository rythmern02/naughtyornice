import type { EpochVerdictMessage } from "@non/shared";
import { canonicalJson } from "@non/shared";
import { encodeAbiParameters, type Hex, keccak256 } from "viem";

/**
 * The ENS actions one verdict causes on Sepolia (PRD § The epoch loop, steps 7-8), in the exact
 * shape of `VerdictActions` in contracts/src/common/Ccip.sol. The operator sends their hash over
 * CCIP from Hedera; anyone executes them on Sepolia. Deterministic, so verify.sh can recompute
 * them from the public verdict and compare.
 */
export interface Birth {
  label: string;
  account: Hex;
  genomeHash: Hex;
  parent: string;
}
export interface Prune {
  label: string;
  books: string;
}
export interface StatusUpdate {
  label: string;
  verdict: string;
}
export interface Actions {
  prunes: Prune[];
  births: Birth[];
  statuses: StatusUpdate[];
}

const labelOf = (name: string) => name.split(".")[0] as string;

/**
 * @param childAccounts EVM address of each child's new Hedera account (ECDSA alias), keyed by the
 *   child's full name. The operator creates the account before bridging; every birth needs one.
 */
export function actionsFromVerdict(
  v: EpochVerdictMessage,
  childAccounts: Record<string, Hex>,
): Actions {
  const pruned = new Set(v.prunes.map((p) => p.elf));
  const byElf = new Map(v.elves.map((e) => [e.elf, e]));
  const prunes = v.prunes.map((p) => {
    const e = byElf.get(p.elf);
    // final books, kept in the graveyard record
    const books = canonicalJson({
      epoch: v.epoch,
      reason: p.reason,
      revenueExt: e?.revenueExt ?? "0",
      cost: e?.cost ?? "0",
      capital: e?.capital ?? "0",
      fitness: e?.fitness ?? "0",
    } as never);
    return { label: labelOf(p.elf), books };
  });
  const births = v.births.map((b) => {
    const account = childAccounts[b.child];
    if (!account) throw new Error(`no account for child ${b.child}`);
    return {
      label: labelOf(b.child),
      account,
      genomeHash: b.genomeHash as Hex,
      parent: b.parent,
    };
  });
  // Every surviving elf's verdict becomes its non.status. Newborns this epoch already say NEWBORN.
  const statuses = v.elves
    .filter((e) => !pruned.has(e.elf))
    .map((e) => ({ label: labelOf(e.elf), verdict: e.verdict }));
  return { prunes, births, statuses };
}

const PRUNE = {
  type: "tuple[]",
  components: [
    { name: "label", type: "string" },
    { name: "books", type: "string" },
  ],
} as const;
const BIRTH = {
  type: "tuple[]",
  components: [
    { name: "label", type: "string" },
    { name: "account", type: "address" },
    { name: "genomeHash", type: "bytes32" },
    { name: "parent", type: "string" },
  ],
} as const;
const STATUS = {
  type: "tuple[]",
  components: [
    { name: "label", type: "string" },
    { name: "verdict", type: "string" },
  ],
} as const;

/** keccak256(abi.encode(prunes, births, statuses)): VerdictActions.hash in Ccip.sol. */
export function actionsHash(a: Actions): Hex {
  return keccak256(encodeAbiParameters([PRUNE, BIRTH, STATUS], [a.prunes, a.births, a.statuses]));
}
