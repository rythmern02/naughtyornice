import { encodeAbiParameters, type Hex, hashDomain, hashTypedData, keccak256, toBytes } from "viem";

/**
 * Record keys and values an elf writes about itself on its own ENSv2 resolver
 * (docs/ADDRESSES.md section 7; all four ENSIPs are Draft).
 */
export const ENS_KEYS = {
  /** ENSIP-26: what the agent is and sells (any format; we use JSON). */
  context: "agent-context",
  /** ENSIP-26: the x402 endpoint. */
  endpoint: "agent-endpoint[web]",
  /** ENSIP-31 (ENSIP-24 data record): concatenated ERC-7930 addresses. */
  paymentPreference: "payment-preference",
  /** ENSIP-28 (ENSIP-24 data record): `accounts[<chainId>]`. */
  accounts: (chainId: number) => `accounts[${chainId}]`,
  /** ENSIP-28: `accounts[<chainId>][<0x lowercase account>]`. */
  accountConsent: (chainId: number, account: Hex) =>
    `accounts[${chainId}][${account.toLowerCase()}]`,
} as const;

/** ENSIP-28 EIP-712 domain: no verifyingContract; chainId is the chain the name lives on. */
export const ensip28Domain = (chainId: number) => ({
  name: "ENS Name Owned Accounts",
  version: "1",
  chainId,
});

export const ENSIP28_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export const ENSIP28_CONSENT_TYPEHASH = keccak256(
  toBytes("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)"),
);

/** ENSIP-28 caps consent expiry at 2 years. */
export const ENSIP28_MAX_EXPIRY_SECONDS = 2 * 365 * 24 * 3600;

export interface Consent {
  node: Hex;
  accountChainId: bigint;
  account: Hex;
  expiresAt: bigint;
}

export function ensip28DomainSeparator(chainId: number): Hex {
  return hashDomain({
    domain: { ...ensip28Domain(chainId), chainId: BigInt(chainId) },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
      ],
    },
  });
}

export function ensip28Digest(nameChainId: number, c: Consent): Hex {
  return hashTypedData({
    domain: ensip28Domain(nameChainId),
    types: ENSIP28_TYPES,
    primaryType: "Consent",
    message: c,
  });
}

/**
 * `accounts[<chainId>]` value: `abi.encode(address account1, address account2, ...)`, i.e.
 * consecutive 32-byte words, each holding an address in its low 20 bytes (ENSIP-28 "Verification"
 * step 1). Not an `address[]`: no offset or length word.
 */
export function encodeOwnedAccounts(accounts: Hex[]): Hex {
  return encodeAbiParameters(
    accounts.map(() => ({ type: "address" })),
    accounts,
  );
}

/** `accounts[<chainId>][<account>]` value: abi.encode(uint256 expiresAt, bytes signature). */
export function encodeConsent(expiresAt: bigint, signature: Hex): Hex {
  return encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
}
