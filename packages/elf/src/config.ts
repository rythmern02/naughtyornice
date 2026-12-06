import { readFileSync } from "node:fs";
import { ElfName, Genome, HEDERA_MAINNET, HEDERA_TESTNET, HederaEntityId } from "@non/shared";
import { z } from "zod";

const csv = z
  .string()
  .transform((s) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url()).min(1));

/** Everything an elf process needs, from the environment. Secrets never come from files in the repo. */
export const ElfEnv = z.object({
  HEDERA_NETWORK: z.enum([HEDERA_TESTNET, HEDERA_MAINNET]),
  HEDERA_MIRROR_URL: z.url(),
  ELF_NAME: ElfName,
  ELF_ACCOUNT_ID: HederaEntityId,
  ELF_PRIVATE_KEY: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/, "raw 32-byte ECDSA key hex"),
  ELF_GENOME_PATH: z.string().min(1),
  ELF_EPOCH_INPUT_CAP_USDC: z.string().regex(/^\d+(\.\d{1,6})?$/),
  /** Below this USDC balance the elf uses its cheapest model and buys no optional inputs. */
  ELF_LOW_BALANCE_USDC: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .default("0.25"),
  /** Most the elf may raise its price above the genome price to keep its margin. */
  ELF_MAX_PRICE_MULTIPLE: z.coerce.number().min(1).max(5).default(2),
  /** Topic for this elf's decision trail (non.decisions.<label>). */
  ELF_DECISIONS_TOPIC_ID: HederaEntityId,
  /**
   * 32-byte seed of the elf's ML-DSA-44 key, for genomes with `crypto: "hybrid"`
   * (docs/POST_QUANTUM.md). Generated apart from the ECDSA key: breaking ECDSA must not reveal it.
   */
  ELF_PQ_SEED: z
    .string()
    .regex(/^(0x)?[0-9a-fA-F]{64}$/, "32-byte hex seed")
    .optional(),
  /** ERC-8004 Identity Registry on this elf's Hedera network (docs/IDENTITY.md). */
  ERC8004_IDENTITY_REGISTRY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
  /** The agentId this elf minted for itself there; absent until it registers. */
  ELF_ERC8004_AGENT_ID: z.coerce.number().int().nonnegative().optional(),
  /** Path prefix when several elves share one host, e.g. /elves/tinsel. */
  ELF_BASE_PATH: z
    .string()
    .regex(/^(\/[a-z0-9-]+)*$/)
    .default(""),
  SUPPLIERS_PATH: z.string().min(1),
  MODELS_PATH: z.string().min(1),
  NON_LEDGER_TOPIC_ID: HederaEntityId,
  X402_FACILITATOR_URLS: csv,
  EPOCH_GENESIS_UNIX: z.coerce.number().int().positive(),
  EPOCH_SECONDS: z.coerce.number().int().positive().default(21_600),
  PORT: z.coerce.number().int().positive().default(8402),
  PUBLIC_URL: z.url(),
  /** Directory for this elf's HCS journals (ledger and decisions). */
  JOURNAL_DIR: z.string().default("var"),
  /** Sepolia checkout (PRD § Uniswap spec): set both to accept ElfCheckout payments. */
  SEPOLIA_RPC_URL: z.url().optional(),
  ELF_CHECKOUT_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
  SEPOLIA_USDC_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .default("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
});
export type ElfEnv = z.infer<typeof ElfEnv>;

export function loadGenome(path: string): Genome {
  return Genome.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function epochClock(genesis: number, seconds: number, now: () => number = () => Date.now()) {
  return () => {
    const t = Math.floor(now() / 1000);
    if (t < genesis) throw new Error("before epoch genesis");
    return Math.floor((t - genesis) / seconds);
  };
}
