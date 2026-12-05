import { encodePacked, type Hex, keccak256 } from "viem";

/**
 * Deterministic randomness for mutation: a keccak256 stream seeded by public data, and integer-only
 * maths, so any machine reproduces every child genome bit for bit (no Math.random, no floats).
 */
export class Rng {
  private counter = 0n;

  constructor(private readonly seed: Hex) {}

  static forChild(scoresHash: Hex, parent: string, childIndex: number): Rng {
    return new Rng(
      keccak256(
        encodePacked(["bytes32", "string", "uint256"], [scoresHash, parent, BigInt(childIndex)]),
      ),
    );
  }

  /** Next 256-bit word. */
  next(): bigint {
    const h = keccak256(encodePacked(["bytes32", "uint256"], [this.seed, this.counter]));
    this.counter += 1n;
    return BigInt(h);
  }

  /** Uniform integer in [0, n). Modulo bias over 2^256 is negligible. */
  below(n: number): number {
    return Number(this.next() % BigInt(n));
  }

  /** True with probability bp / 10000. */
  chance(bp: number): boolean {
    return this.below(10_000) < bp;
  }

  /**
   * Approximately standard normal, in millionths: Irwin–Hall sum of 12 uniforms minus 6.
   * Range is [-6, 6]; mean 0, variance 1.
   */
  normalMicro(): bigint {
    let s = 0n;
    for (let i = 0; i < 12; i++) s += this.next() % 1_000_001n;
    return s - 6_000_000n;
  }
}

const ONE = 10n ** 18n;

/** e^(x / 1e6) in 1e18 fixed point, by Taylor series on bigints (|x| <= 2e6 here). */
export function expMicro(xMicro: bigint): bigint {
  const x = (xMicro * ONE) / 1_000_000n;
  let term = ONE;
  let sum = ONE;
  for (let k = 1n; k < 40n; k++) {
    term = (term * x) / (ONE * k);
    if (term === 0n) break;
    sum += term;
  }
  return sum;
}
