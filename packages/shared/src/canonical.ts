import { type Hex, keccak256, stringToBytes } from "viem";

/** JSON values allowed in hashed/signed protocol objects. Floats are banned: amounts are decimal strings. */
export type CanonicalValue =
  | string
  | boolean
  | null
  | number
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

/**
 * Deterministic JSON: object keys sorted by UTF-16 code unit order, no whitespace, `undefined`
 * properties dropped. Numbers must be safe integers so every implementation serialises them the
 * same way. Any verdict or ledger hash is keccak256 over the UTF-8 bytes of this string.
 */
export function canonicalJson(value: unknown): string {
  return serialise(value, "$");
}

function serialise(value: unknown, path: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new TypeError(`canonicalJson: non-integer or unsafe number at ${path}: ${value}`);
      }
      return String(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((v, i) => serialise(v, `${path}[${i}]`)).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`canonicalJson: non-plain object at ${path}`);
      }
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${serialise(v, `${path}.${k}`)}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported ${typeof value} at ${path}`);
  }
}

/** keccak256 of the canonical JSON encoding. */
export function canonicalHash(value: unknown): Hex {
  return keccak256(stringToBytes(canonicalJson(value)));
}
