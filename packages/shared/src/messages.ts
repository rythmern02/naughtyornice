import { type Hex, recoverMessageAddress } from "viem";
import type { LocalAccount } from "viem/accounts";
import { z } from "zod";
import { canonicalHash } from "./canonical.js";
import { HEDERA_MAINNET, HEDERA_TESTNET, SEPOLIA, SERVICES, TOKEN_DECIMALS } from "./constants.js";
import { Genome, genomeHash } from "./genome.js";
import {
  ElfName,
  Epoch,
  EvmAddress,
  EvmTxHash,
  exactAmount,
  HederaEntityId,
  HederaTxId,
  Hex32,
  Signature,
} from "./primitives.js";

const LedgerToken = z.enum(Object.keys(TOKEN_DECIMALS) as [keyof typeof TOKEN_DECIMALS]);
const LedgerChain = z.enum([HEDERA_TESTNET, HEDERA_MAINNET, SEPOLIA]);

/**
 * Fields shared by REVENUE and COST lines on `non.ledger` (PRD § Hedera spec → Ledger message schema).
 * `chain` is an addition to the PRD example: Sepolia checkout revenue (PRD § Uniswap spec) settles
 * on another chain, so a line names its chain and carries `hederaTxId` (Hedera) or `txHash` (EVM).
 * Omitted `chain` means hedera:testnet, which keeps the PRD example valid as written.
 */
const ledgerBase = {
  v: z.literal(1),
  elf: ElfName,
  epoch: Epoch,
  chain: LedgerChain.optional(),
  counterparty: z.union([HederaEntityId, EvmAddress]),
  amount: z.string(),
  token: LedgerToken,
  hederaTxId: HederaTxId.optional(),
  txHash: EvmTxHash.optional(),
  sig: Signature,
};

function refineLedger(
  m: {
    chain?: z.infer<typeof LedgerChain> | undefined;
    amount: string;
    token: keyof typeof TOKEN_DECIMALS;
    counterparty: string;
    hederaTxId?: string | undefined;
    txHash?: string | undefined;
  },
  ctx: z.RefinementCtx,
) {
  const chain = m.chain ?? HEDERA_TESTNET;
  if (!exactAmount(m.token).safeParse(m.amount).success) {
    ctx.addIssue({
      code: "custom",
      path: ["amount"],
      message: `amount must have exactly ${TOKEN_DECIMALS[m.token]} decimals for ${m.token}`,
    });
  }
  const isHedera = chain !== SEPOLIA;
  if (isHedera) {
    if (!m.hederaTxId)
      ctx.addIssue({ code: "custom", path: ["hederaTxId"], message: "required on Hedera" });
    if (m.txHash)
      ctx.addIssue({ code: "custom", path: ["txHash"], message: "not allowed on Hedera" });
    if (!HederaEntityId.safeParse(m.counterparty).success) {
      ctx.addIssue({
        code: "custom",
        path: ["counterparty"],
        message: "Hedera account ID expected",
      });
    }
  } else {
    if (!m.txHash)
      ctx.addIssue({ code: "custom", path: ["txHash"], message: "required on EVM chains" });
    if (m.hederaTxId)
      ctx.addIssue({ code: "custom", path: ["hederaTxId"], message: "not allowed on EVM" });
    if (!EvmAddress.safeParse(m.counterparty).success) {
      ctx.addIssue({ code: "custom", path: ["counterparty"], message: "EVM address expected" });
    }
  }
}

export const RevenueMessage = z
  .object({
    ...ledgerBase,
    type: z.literal("REVENUE"),
    service: z.enum(SERVICES),
    requestHash: Hex32,
    responseHash: Hex32,
  })
  .strict()
  .superRefine(refineLedger);
export type RevenueMessage = z.infer<typeof RevenueMessage>;

/** What a COST line paid for (PRD § Selection engine: C = inference, inputs, Hedera fees, swap fees). */
export const COST_CATEGORIES = ["inference", "input", "hedera-fee", "swap-fee"] as const;

export const CostMessage = z
  .object({
    ...ledgerBase,
    type: z.literal("COST"),
    category: z.enum(COST_CATEGORIES),
    /** The service call this cost was incurred for, when attributable. */
    service: z.enum(SERVICES).optional(),
    requestHash: Hex32.optional(),
    responseHash: Hex32.optional(),
  })
  .strict()
  .superRefine(refineLedger)
  .superRefine((m, ctx) => {
    if ((m.category === "input" || m.category === "inference") && !m.requestHash) {
      ctx.addIssue({
        code: "custom",
        path: ["requestHash"],
        message: "input and inference costs must carry the request hash",
      });
    }
  });
export type CostMessage = z.infer<typeof CostMessage>;

export const LedgerMessage = z.union([RevenueMessage, CostMessage]);
export type LedgerMessage = RevenueMessage | CostMessage;

/** Consensus timestamp as Mirror Node prints it: seconds.nanoseconds. */
const ConsensusTs = z.string().regex(/^\d+\.\d{9}$/, "expected seconds.nanoseconds");
/** Signed decimal string (fitness may be negative). Judge output uses fixed precision. */
const SignedDecimal = z.string().regex(/^-?(0|[1-9]\d*)(\.\d+)?$/, "expected signed decimal");
const Usdc = exactAmount("USDC");

/** Santa topic messages (PRD § Hedera spec → HCS topics: EPOCH_OPEN, EPOCH_VERDICT, PRUNE, BIRTH). */
export const EpochOpenMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("EPOCH_OPEN"),
    epoch: Epoch,
    /** Unix seconds. */
    startsAt: z.number().int().positive(),
    closesAt: z.number().int().positive(),
    challengeWindowSeconds: z.number().int().nonnegative(),
    /** EVM address of the HIP-1215 scheduled close, once created. */
    scheduledClose: EvmAddress.optional(),
  })
  .strict()
  .refine((m) => m.closesAt > m.startsAt, { message: "closesAt must be after startsAt" });
export type EpochOpenMessage = z.infer<typeof EpochOpenMessage>;

export const VERDICTS = ["NEWBORN", "NAUGHTY", "NICE", "NEUTRAL"] as const;
export const PRUNE_REASONS = ["NEGATIVE_FITNESS", "BELOW_MIN_CAPITAL", "QUANTUM_UNSAFE"] as const;

export const ElfVerdict = z
  .object({
    elf: ElfName,
    /** Epochs alive, counting this one. */
    age: z.number().int().positive(),
    /** R_ext: verified outside revenue after exclusions, USDC. */
    revenueExt: Usdc,
    /** C: verified costs, USDC. */
    cost: Usdc,
    /** K: average working capital over the epoch, USDC. */
    capital: Usdc,
    /** D: distinct outside payers. */
    payers: z.number().int().nonnegative(),
    /** F: fitness, signed decimal. */
    fitness: SignedDecimal,
    verdict: z.enum(VERDICTS),
    /** Reconciliation and exclusion flags for this elf's lines (e.g. unmatched, reciprocal). */
    flags: z.array(z.string().regex(/^[A-Z_]+(:[A-Za-z0-9.@_-]+)?$/)).default([]),
  })
  .strict();
export type ElfVerdict = z.infer<typeof ElfVerdict>;

export const EpochVerdictMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("EPOCH_VERDICT"),
    epoch: Epoch,
    /** Git commit of the judge code that produced this verdict. */
    judgeVersion: z.string().regex(/^[0-9a-f]{40}$/),
    /** Ledger window judged: consensus timestamps (inclusive start, exclusive end). */
    window: z.object({ from: ConsensusTs, to: ConsensusTs }).strict(),
    ledgerTopic: HederaEntityId,
    /**
     * Present only once the quantum canary has tripped before the window's end
     * (docs/POST_QUANTUM.md). Absent in every earlier verdict, so their hashes are unchanged.
     */
    quantum: z
      .object({ canary: EvmAddress, trippedAt: z.number().int().positive() })
      .strict()
      .optional(),
    elves: z.array(ElfVerdict).min(1),
    prunes: z.array(z.object({ elf: ElfName, reason: z.enum(PRUNE_REASONS) }).strict()),
    births: z.array(
      z
        .object({
          parent: ElfName,
          childIndex: z.number().int().nonnegative(),
          child: ElfName,
          genomeHash: Hex32,
        })
        .strict(),
    ),
  })
  .strict()
  .superRefine((m, ctx) => {
    const names = m.elves.map((e) => e.elf);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: "custom", path: ["elves"], message: "duplicate elf" });
    }
    for (const [i, p] of m.prunes.entries()) {
      const e = m.elves.find((x) => x.elf === p.elf);
      if (e?.verdict !== "NAUGHTY") {
        ctx.addIssue({
          code: "custom",
          path: ["prunes", i],
          message: "pruned elf must be NAUGHTY",
        });
      }
    }
    for (const [i, b] of m.births.entries()) {
      const e = m.elves.find((x) => x.elf === b.parent);
      if (e?.verdict !== "NICE") {
        ctx.addIssue({ code: "custom", path: ["births", i], message: "parent must be NICE" });
      }
    }
  });
export type EpochVerdictMessage = z.infer<typeof EpochVerdictMessage>;

/** The hash committed on-chain by SantaEpoch.publishVerdict and used as mutation entropy. */
export function verdictHash(m: EpochVerdictMessage): Hex {
  return canonicalHash(EpochVerdictMessage.parse(m));
}

export const PruneMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("PRUNE"),
    epoch: Epoch,
    elf: ElfName,
    reason: z.enum(PRUNE_REASONS),
    verdictHash: Hex32,
    /** Final books copied from the verdict, for the tombstone. */
    finalBooks: z.object({ revenueExt: Usdc, cost: Usdc, fitness: SignedDecimal }).strict(),
    /** Vault sweep transaction, once executed. */
    sweepTxId: HederaTxId.optional(),
  })
  .strict();
export type PruneMessage = z.infer<typeof PruneMessage>;

export const BirthMessage = z
  .object({
    v: z.literal(1),
    type: z.literal("BIRTH"),
    epoch: Epoch,
    elf: ElfName,
    /** null only for generation-0 founders, which have no parent and no verdict. */
    parent: ElfName.nullable(),
    generation: z.number().int().nonnegative(),
    childIndex: z.number().int().nonnegative(),
    genome: Genome,
    genomeHash: Hex32,
    account: HederaEntityId,
    evmAddress: EvmAddress,
    verdictHash: Hex32.nullable(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (genomeHash(m.genome) !== m.genomeHash) {
      ctx.addIssue({ code: "custom", path: ["genomeHash"], message: "does not match genome" });
    }
    const founder = m.parent === null;
    if (founder !== (m.verdictHash === null) || founder !== (m.generation === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["parent"],
        message:
          "founders have parent=null, verdictHash=null, generation=0; children have all three",
      });
    }
  });
export type BirthMessage = z.infer<typeof BirthMessage>;

export const SantaMessage = z.union([
  EpochOpenMessage,
  EpochVerdictMessage,
  PruneMessage,
  BirthMessage,
]);
export type SantaMessage = z.infer<typeof SantaMessage>;

/* ---------- ledger signatures ---------- */

/**
 * Ledger lines are signed by the elf's ECDSA (secp256k1) key: EIP-191 personal_sign over the
 * 32-byte keccak256 of the canonical JSON of the line without `sig`. The non.ledger topic's submit
 * key admits every fleet key, so this signature is what binds a line to one elf.
 */
export function ledgerDigest(m: Omit<LedgerMessage, "sig">): Hex {
  const { sig: _ignored, ...rest } = m as LedgerMessage;
  return canonicalHash(rest);
}

export async function signLedgerMessage<T extends Omit<LedgerMessage, "sig">>(
  unsigned: T,
  account: LocalAccount,
): Promise<T & { sig: Hex }> {
  const sig = await account.signMessage({ message: { raw: ledgerDigest(unsigned) } });
  const signed = { ...unsigned, sig: sig.toLowerCase() as Hex };
  LedgerMessage.parse(signed);
  return signed;
}

/** Recover the EVM address that signed a ledger line. Callers compare it with the elf's registered key. */
export async function recoverLedgerSigner(m: LedgerMessage): Promise<Hex> {
  return recoverMessageAddress({ message: { raw: ledgerDigest(m) }, signature: m.sig as Hex });
}
