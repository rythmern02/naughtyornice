/**
 * Exact decimal <-> atomic-unit conversion. Money never passes through floating point.
 */
export function toAtomic(decimal: string, decimals: number): bigint {
  const m = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(decimal);
  if (!m) throw new TypeError(`not a non-negative decimal: ${decimal}`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new RangeError(`${decimal} has more than ${decimals} decimals`);
  return (
    BigInt(m[1] as string) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0")
  );
}

/** Format atomic units with exactly `decimals` fractional digits (the ledger's amount format). */
export function fromAtomic(atomic: bigint, decimals: number): string {
  if (atomic < 0n) throw new RangeError("negative amount");
  const s = atomic.toString().padStart(decimals + 1, "0");
  return decimals === 0 ? s : `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}
