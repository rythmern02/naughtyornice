import { describe, expect, it } from "vitest";
import { canonicalHash, canonicalJson } from "../src/canonical.js";

describe("canonicalJson", () => {
  it("sorts keys recursively and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [true, null], c: "x" }, z: undefined })).toBe(
      '{"a":{"c":"x","d":[true,null]},"b":1}',
    );
  });

  it("is insensitive to key insertion order", () => {
    expect(canonicalHash({ a: "1", b: "2" })).toBe(canonicalHash({ b: "2", a: "1" }));
  });

  it("rejects floats, unsafe integers and non-plain objects", () => {
    expect(() => canonicalJson({ amount: 0.05 })).toThrow(/non-integer/);
    expect(() => canonicalJson(2 ** 60)).toThrow(/unsafe/);
    expect(() => canonicalJson({ d: new Date(0) })).toThrow(/non-plain/);
    expect(() => canonicalJson({ n: 1n })).toThrow(/bigint/);
  });

  it("matches an independently computed vector (cast keccak)", () => {
    expect(canonicalJson({ b: [1, true], a: "1" })).toBe('{"a":"1","b":[1,true]}');
    expect(canonicalHash({ b: [1, true], a: "1" })).toBe(
      "0xf1568ca357f985fc1bbc47128e0580b9967ce89353c8361c0f61ded7b400e4c1",
    );
  });
});
