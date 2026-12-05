import { describe, expect, it } from "vitest";
import { fromAtomic, toAtomic } from "../src/amounts.js";

describe("amounts", () => {
  it("converts USDC decimals exactly", () => {
    expect(toAtomic("0.05", 6)).toBe(50_000n);
    expect(toAtomic("0.050000", 6)).toBe(50_000n);
    expect(toAtomic("12", 6)).toBe(12_000_000n);
    expect(toAtomic("0", 6)).toBe(0n);
    expect(fromAtomic(50_000n, 6)).toBe("0.050000");
    expect(fromAtomic(3n, 8)).toBe("0.00000003");
    expect(fromAtomic(123_456_789n, 0)).toBe("123456789");
  });

  it("round-trips", () => {
    for (const v of ["0.000001", "1.5", "999999.999999"]) {
      expect(toAtomic(fromAtomic(toAtomic(v, 6), 6), 6)).toBe(toAtomic(v, 6));
    }
  });

  it("rejects excess precision, negatives and junk", () => {
    expect(() => toAtomic("0.0000001", 6)).toThrow(RangeError);
    expect(() => toAtomic("-1", 6)).toThrow(TypeError);
    expect(() => toAtomic("1e-6", 6)).toThrow(TypeError);
    expect(() => toAtomic("01", 6)).toThrow(TypeError);
    expect(() => fromAtomic(-1n, 6)).toThrow(RangeError);
  });
});
