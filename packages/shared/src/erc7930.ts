import { type Hex, isHex } from "viem";

/**
 * ERC-7930 Interoperable Address, version 1, EVM (eip155) chain type only — the subset ENSIP-25
 * and ENSIP-31 use for EVM chains. Layout, verified against the worked examples in ENSIP-25 and
 * ENSIP-31 (see docs/ADDRESSES.md):
 *
 *   version (2 bytes, 0x0001) | chainType (2 bytes, 0x0000 = eip155)
 *   | chainRefLen (1 byte) | chainRef (big-endian chain id, minimal bytes)
 *   | addrLen (1 byte, 20 or 0 for a chain's native asset) | address
 */
export interface InteropAddress {
  chainId: bigint;
  /** Lowercase 20-byte address, or null for a chain identifier (native asset). */
  address: Hex | null;
}

const VERSION = "0001";
const CHAIN_TYPE_EIP155 = "0000";

export function encodeInteropAddress({ chainId, address }: InteropAddress): Hex {
  if (chainId <= 0n) throw new RangeError("chainId must be positive");
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = ref.length / 2;
  if (refLen > 255) throw new RangeError("chainId too large");
  let addr = "";
  if (address !== null) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new TypeError("address must be 20 bytes");
    addr = address.slice(2).toLowerCase();
  }
  return `0x${VERSION}${CHAIN_TYPE_EIP155}${byte(refLen)}${ref}${byte(addr.length / 2)}${addr}`;
}

/** Decode one address starting at `offset` (in hex chars, after 0x). Returns it and the next offset. */
function decodeAt(hex: string, offset: number): { value: InteropAddress; next: number } {
  const take = (n: number) => {
    if (offset + n * 2 > hex.length) throw new RangeError("ERC-7930: truncated");
    const s = hex.slice(offset, offset + n * 2);
    offset += n * 2;
    return s;
  };
  if (take(2) !== VERSION) throw new RangeError("ERC-7930: unsupported version");
  if (take(2) !== CHAIN_TYPE_EIP155) throw new RangeError("ERC-7930: only eip155 is supported");
  const refLen = Number.parseInt(take(1), 16);
  if (refLen === 0) throw new RangeError("ERC-7930: empty chain reference");
  const chainId = BigInt(`0x${take(refLen)}`);
  const addrLen = Number.parseInt(take(1), 16);
  if (addrLen !== 0 && addrLen !== 20)
    throw new RangeError("ERC-7930: EVM address must be 20 bytes");
  const address = addrLen === 0 ? null : (`0x${take(addrLen)}` as Hex);
  return { value: { chainId, address }, next: offset };
}

export function decodeInteropAddress(value: Hex): InteropAddress {
  const hex = normalise(value);
  const { value: out, next } = decodeAt(hex, 0);
  if (next !== hex.length) throw new RangeError("ERC-7930: trailing bytes");
  return out;
}

/** ENSIP-31 `payment-preference` record: entries concatenated with no delimiter. Empty = no preference. */
export function encodePaymentPreference(entries: InteropAddress[]): Hex {
  return `0x${entries.map((e) => encodeInteropAddress(e).slice(2)).join("")}`;
}

/** Parse an ENSIP-31 record. Per ENSIP-31, a malformed entry invalidates the whole record (throws). */
export function decodePaymentPreference(value: Hex): InteropAddress[] {
  const hex = normalise(value);
  const out: InteropAddress[] = [];
  let offset = 0;
  while (offset < hex.length) {
    const { value: entry, next } = decodeAt(hex, offset);
    out.push(entry);
    offset = next;
  }
  return out;
}

/** Hedera "long-zero" EVM address for an entity ID shard.realm.num (shard and realm must be 0). */
export function hederaLongZeroAddress(entityId: string): Hex {
  const m = /^0\.0\.(\d+)$/.exec(entityId);
  if (!m?.[1]) throw new TypeError("only 0.0.N entity IDs map to long-zero addresses");
  return `0x${BigInt(m[1]).toString(16).padStart(40, "0")}`;
}

function byte(n: number): string {
  return n.toString(16).padStart(2, "0");
}

function normalise(value: Hex): string {
  if (!isHex(value)) throw new TypeError("expected 0x-prefixed hex");
  return value.slice(2).toLowerCase();
}
