import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { callElf } from "../src/index.js";

let signCalls = 0;
const signer = {
  accountId: "0.0.3003",
  createPartiallySignedTransferTransaction: async () => {
    signCalls++;
    throw new Error("must not sign");
  },
};

describe("callElf", () => {
  it("checks the elf receipt against the exact response bytes", async () => {
    const body = '{"ok":true}';
    const receipt = {
      requestHash: `0x${"a".repeat(64)}`,
      responseHash: keccak256(toBytes(body)),
      payer: "0.0.3003",
      hederaTxId: "0.0.1@1.000000001",
      ledgerTopic: "0.0.9",
    };
    const fetchImpl = (async () =>
      new Response(body, {
        status: 200,
        headers: { "x-non-receipt": JSON.stringify(receipt) },
      })) as typeof fetch;
    const r = await callElf({ url: "http://elf.local/x", signer, maxAmount: 1n, fetchImpl });
    expect(r.data).toEqual({ ok: true });
    expect(r.receiptMatches).toBe(true);

    const tampered = (async () =>
      new Response('{"ok":false}', {
        status: 200,
        headers: { "x-non-receipt": JSON.stringify(receipt) },
      })) as typeof fetch;
    expect(
      (await callElf({ url: "http://elf.local/x", signer, maxAmount: 1n, fetchImpl: tampered }))
        .receiptMatches,
    ).toBe(false);
  });

  it("never signs above maxAmount", async () => {
    const required = {
      x402Version: 2,
      error: "Payment required",
      resource: { url: "http://elf.local/x", description: "", mimeType: "application/json" },
      accepts: [
        {
          scheme: "exact",
          network: "hedera:testnet",
          amount: "50000",
          asset: "0.0.429274",
          payTo: "0.0.1001",
          maxTimeoutSeconds: 120,
          extra: { feePayer: "0.0.7162784" },
        },
      ],
    };
    const fetchImpl = (async () =>
      new Response("{}", {
        status: 402,
        headers: { "payment-required": Buffer.from(JSON.stringify(required)).toString("base64") },
      })) as typeof fetch;
    signCalls = 0;
    await expect(
      callElf({ url: "http://elf.local/x", signer, maxAmount: 49_999n, fetchImpl }),
    ).rejects.toThrow();
    expect(signCalls).toBe(0);
    // control: at the price, the client does try to sign
    await expect(
      callElf({ url: "http://elf.local/x", signer, maxAmount: 50_000n, fetchImpl }),
    ).rejects.toThrow();
    expect(signCalls).toBe(1);
  });
});
