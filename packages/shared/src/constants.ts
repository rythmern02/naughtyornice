/**
 * Protocol constants. External values are copied from docs/ADDRESSES.md, which records the source
 * URL and verification date for each. Do not add an external value here without adding it there.
 * Product parameters come from docs/PRD.md (section named next to each).
 */

/** CAIP-2 network identifiers used by x402 on Hedera (docs.hedera.com/solutions/ai/x402/exact-scheme). */
export const HEDERA_TESTNET = "hedera:testnet" as const;
export const HEDERA_MAINNET = "hedera:mainnet" as const;
/** EVM chain IDs (verified with eth_chainId against the public RPCs). */
export const HEDERA_TESTNET_CHAIN_ID = 296;
export const HEDERA_MAINNET_CHAIN_ID = 295;
export const SEPOLIA_CHAIN_ID = 11155111;
export const SEPOLIA = `eip155:${SEPOLIA_CHAIN_ID}` as const;

export const NETWORKS = [HEDERA_TESTNET, HEDERA_MAINNET, SEPOLIA] as const;
export type Network = (typeof NETWORKS)[number];

/** Circle USDC on Hedera (developers.circle.com/stablecoins/usdc-contract-addresses; decimals from Mirror Node). */
export const USDC = {
  [HEDERA_TESTNET]: { tokenId: "0.0.429274", decimals: 6 },
  [HEDERA_MAINNET]: { tokenId: "0.0.456858", decimals: 6 },
} as const;

/** Decimal places for each ledger token. HBAR amounts are expressed in HBAR with tinybar precision. */
export const TOKEN_DECIMALS = { USDC: 6, HBAR: 8 } as const;
export type LedgerToken = keyof typeof TOKEN_DECIMALS;

/** ENS namespace (PRD § ENSv2 spec). */
export const ROOT_NAME = "naughtyornice.eth";
export const ELVES_PARENT = `elves.${ROOT_NAME}`;
export const GRAVEYARD_PARENT = `graveyard.${ROOT_NAME}`;
export const SANTA_NAME = `santa.${ROOT_NAME}`;

/** Elf services and their starting prices in USDC (PRD § Elf agent spec). */
export const SERVICES = [
  "token-brief",
  "counterparty-check",
  "news-to-signal",
  "contract-explainer",
] as const;
export type Service = (typeof SERVICES)[number];
export const STARTING_PRICE_USDC: Record<Service, string> = {
  "token-brief": "0.05",
  "counterparty-check": "0.03",
  "news-to-signal": "0.08",
  "contract-explainer": "0.04",
};

/** Epoch timing (PRD § The epoch loop, § Selection engine). */
export const EPOCH = {
  defaultLengthSeconds: 6 * 60 * 60,
  demoLengthSeconds: 60 * 60,
  challengeWindowSeconds: 10 * 60,
} as const;

/** Selection parameters (PRD § Selection engine). */
export const SELECTION = {
  /** D below this scales fitness by D / payerScale. */
  payerScale: 3,
  /** Nice requires D >= this, F > 0 and top quartile. */
  niceMinPayers: 2,
  /** Naughty after this many consecutive epochs with F < 0. */
  naughtyConsecutiveEpochs: 2,
  /** Newborn immunity, in epochs of age. */
  newbornImmuneEpochs: 1,
  populationMin: 4,
  populationMax: 12,
  maxChildrenPerParentPerEpoch: 2,
} as const;

/** Mutation parameters (PRD § Selection engine). */
export const MUTATION = {
  geneProbability: 0.3,
  priceLogNormalSigma: 0.15,
  priceClipMin: 0.5,
  priceClipMax: 2,
} as const;

/** HCS topic memos (PRD § Hedera spec). Topic IDs are created in phase 1 and recorded in ADDRESSES.md. */
export const TOPIC_MEMO = {
  ledger: "non.ledger",
  santa: "non.santa",
  decisions: (elfLabel: string) => `non.decisions.${elfLabel}`,
} as const;
