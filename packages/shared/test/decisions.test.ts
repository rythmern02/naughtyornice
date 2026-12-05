import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  HCS_CHUNK_BYTES,
  recoverDecisionSigner,
  signDecision,
} from "../src/index.js";

const account = privateKeyToAccount(generatePrivateKey());
const H = (c: string) => `0x${c.repeat(64)}` as const;
const bought = (supplier: string) => ({
  supplier,
  action: "bought" as const,
  reason: "required" as const,
  hederaTxId: "0.0.7162784@1796481585.255094519",
});
const base = {
  v: 1 as const,
  type: "DECISION" as const,
  elf: "snowdrop-longest-label.elves.naughtyornice.eth",
  epoch: 12345,
  service: "counterparty-check" as const,
  requestHash: H("a"),
  responseHash: H("b"),
  revenueTxId: "0.0.7162784@1796481583.165803745",
  mode: "normal" as const,
  model: "nvidia/nemotron-3-super-120b",
};

describe("decision messages", () => {
  it("worst realistic case (4 bought inputs) fits one HCS chunk and recovers its signer", async () => {
    const m = await signDecision(
      {
        ...base,
        inputs: ["paidcheck-check", "vouch-signal", "vouch-price", "rhizo-inference"].map(bought),
      },
      account,
    );
    const bytes = new TextEncoder().encode(canonicalJson(m)).length;
    expect(bytes).toBeLessThanOrEqual(HCS_CHUNK_BYTES);
    expect((await recoverDecisionSigner(m)).toLowerCase()).toBe(account.address.toLowerCase());
  });

  it("refuses to sign a decision that would be chunked", async () => {
    await expect(
      signDecision(
        {
          ...base,
          inputs: Array.from({ length: 4 }, (_, i) =>
            bought(`supplier-with-a-much-much-longer-name-${i}`),
          ),
        },
        account,
      ),
    ).rejects.toThrow(/chunk/);
  });

  it("rejects unknown reason codes and failed calls with a revenue tx are allowed to be null", async () => {
    await expect(
      signDecision({ ...base, inputs: [{ ...bought("x"), reason: "because" as never }] }, account),
    ).rejects.toThrow();
    const m = await signDecision(
      { ...base, responseHash: null, revenueTxId: null, inputs: [] },
      account,
    );
    expect(m.revenueTxId).toBeNull();
  });
});
