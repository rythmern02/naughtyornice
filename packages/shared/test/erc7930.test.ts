import { describe, expect, it } from "vitest";
import {
  decodeInteropAddress,
  decodePaymentPreference,
  encodeInteropAddress,
  encodePaymentPreference,
  hederaLongZeroAddress,
} from "../src/erc7930.js";

// Vectors copied from the ENSIP-31 and ENSIP-25 worked examples (docs.ens.domains/ensip/31, /25).
const USDC_ETH = "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_BASE = "0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH_NATIVE = "0x00010000010100";
const ENSIP31_RECORD =
  "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100";
const ERC8004_MAINNET = "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432";

describe("ERC-7930 (ENSIP-25 / ENSIP-31 vectors)", () => {
  it("encodes the ENSIP-31 single-entry examples", () => {
    expect(
      encodeInteropAddress({ chainId: 1n, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }),
    ).toBe(USDC_ETH);
    expect(
      encodeInteropAddress({
        chainId: 8453n,
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      }),
    ).toBe(USDC_BASE);
    expect(encodeInteropAddress({ chainId: 1n, address: null })).toBe(ETH_NATIVE);
  });

  it("encodes the ENSIP-25 ERC-8004 registry example", () => {
    expect(
      encodeInteropAddress({ chainId: 1n, address: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" }),
    ).toBe(ERC8004_MAINNET);
  });

  it("round-trips the ENSIP-31 concatenated record", () => {
    const entries = decodePaymentPreference(ENSIP31_RECORD);
    expect(entries).toEqual([
      { chainId: 1n, address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
      { chainId: 8453n, address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
      { chainId: 1n, address: null },
    ]);
    expect(encodePaymentPreference(entries)).toBe(ENSIP31_RECORD);
  });

  it("treats an empty record as no preference", () => {
    expect(decodePaymentPreference("0x")).toEqual([]);
  });

  it("rejects malformed records as a whole", () => {
    expect(() => decodePaymentPreference(`${ENSIP31_RECORD}00`)).toThrow();
    expect(() => decodeInteropAddress(`${USDC_ETH}ff`)).toThrow(/trailing/);
    expect(() => decodeInteropAddress("0x0002000001011400")).toThrow(/version/);
    expect(() =>
      decodeInteropAddress("0x00010002010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"),
    ).toThrow(/eip155/);
  });

  it("maps Hedera entity IDs to long-zero addresses", () => {
    expect(hederaLongZeroAddress("0.0.429274")).toBe("0x0000000000000000000000000000000000068cda");
    expect(() => hederaLongZeroAddress("1.0.5")).toThrow();
  });
});
