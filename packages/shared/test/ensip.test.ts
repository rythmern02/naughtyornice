import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  ENS_KEYS,
  ENSIP28_CONSENT_TYPEHASH,
  ENSIP28_TYPES,
  encodeConsent,
  encodeOwnedAccounts,
  ensip28Domain,
  ensip28DomainSeparator,
} from "../src/ensip.js";

describe("ENSIP-28 owned accounts (constants from the ENSIP text)", () => {
  it("Consent typehash and domain separators match the spec", () => {
    expect(ENSIP28_CONSENT_TYPEHASH).toBe(
      "0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d",
    );
    expect(ensip28DomainSeparator(1)).toBe(
      "0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0",
    );
    expect(ensip28DomainSeparator(11155111)).toBe(
      "0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6",
    );
  });

  it("accounts[<chain>] is consecutive 32-byte words, not an address[]", () => {
    const a = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
    const b = "0xb8c2c29ee19d8307cb7255e1cd9cbde883a267d5";
    expect(encodeOwnedAccounts([a, b])).toBe(
      `0x${a.slice(2).padStart(64, "0")}${b.slice(2).padStart(64, "0")}`,
    );
    expect(ENS_KEYS.accountConsent(296, "0xB305D565e08f2D6499584502dD7566050ae52032")).toBe(
      "accounts[296][0xb305d565e08f2d6499584502dd7566050ae52032]",
    );
  });

  it("a consent signed by the account recovers to it", async () => {
    const acct = privateKeyToAccount(`0x${"42".repeat(32)}`);
    const message = {
      node: `0x${"ab".repeat(32)}` as const,
      accountChainId: 296n,
      account: acct.address,
      expiresAt: 1_800_000_000n,
    };
    const sig = await acct.signTypedData({
      domain: ensip28Domain(11155111),
      types: ENSIP28_TYPES,
      primaryType: "Consent",
      message,
    });
    const who = await recoverTypedDataAddress({
      domain: ensip28Domain(11155111),
      types: ENSIP28_TYPES,
      primaryType: "Consent",
      message,
      signature: sig,
    });
    expect(who).toBe(acct.address);
    expect(encodeConsent(message.expiresAt, sig).length).toBeGreaterThan(2 + 64 * 3);
  });
});
