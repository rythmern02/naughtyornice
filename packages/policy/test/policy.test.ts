import { describe, expect, it } from "vitest";
import {
  checkIntent,
  checkTransfer,
  type ParsedTransfer,
  type PaymentIntent,
  type PolicyConfig,
  SpendLedger,
} from "../src/index.js";

const USDC = "0.0.429274";
const ELF = "0.0.9000001";
const SUPPLIER = "0.0.11726403";
const FACILITATOR = "0.0.7162784";

const cfg: PolicyConfig = {
  network: "hedera:testnet",
  payer: ELF,
  tokens: { [USDC]: { perCall: 20_000n, perEpoch: 100_000n } },
  recipients: new Set([SUPPLIER]),
  feePayers: new Set([FACILITATOR]),
};

const intent: PaymentIntent = {
  network: "hedera:testnet",
  token: USDC,
  amount: 3_200n,
  payTo: SUPPLIER,
  epoch: 0,
};

const tx = (over: Partial<ParsedTransfer> = {}): ParsedTransfer => ({
  feePayer: FACILITATOR,
  hbar: [],
  tokens: [
    { token: USDC, account: ELF, amount: -3_200n },
    { token: USDC, account: SUPPLIER, amount: 3_200n },
  ],
  nftCount: 0,
  hasApprovedTransfers: false,
  ...over,
});

describe("checkIntent", () => {
  it("allows a capped payment to a registered supplier", () => {
    expect(checkIntent(cfg, new SpendLedger(), intent)).toEqual({ allow: true });
  });

  it.each<[string, Partial<PaymentIntent>, RegExp]>([
    ["other network", { network: "hedera:mainnet" }, /network/],
    ["unlisted token", { token: "0.0.1234" }, /token/],
    ["HBAR when not listed", { token: "0.0.0" }, /token/],
    ["unregistered recipient", { payTo: "0.0.666" }, /registered supplier/],
    ["self payment", { payTo: ELF }, /self/],
    ["zero amount", { amount: 0n }, /positive/],
    ["over per-call cap", { amount: 20_001n }, /per-call/],
  ])("denies %s", (_n, patch, reason) => {
    const d = checkIntent(cfg, new SpendLedger(), { ...intent, ...patch });
    expect(d.allow).toBe(false);
    if (!d.allow) expect(d.reason).toMatch(reason);
  });

  it("enforces the per-epoch cap across reservations and frees it on release", () => {
    const ledger = new SpendLedger();
    const big = { ...intent, amount: 20_000n };
    for (let i = 0; i < 5; i++) {
      expect(checkIntent(cfg, ledger, big).allow).toBe(true);
      ledger.reserve(big);
    }
    expect(checkIntent(cfg, ledger, { ...intent, amount: 1n }).allow).toBe(false);
    // Next epoch starts fresh.
    expect(checkIntent(cfg, ledger, { ...big, epoch: 1 }).allow).toBe(true);
    ledger.release(big);
    expect(checkIntent(cfg, ledger, big).allow).toBe(true);
    expect(() => new SpendLedger().release(big)).toThrow();
  });
});

describe("checkTransfer", () => {
  it("allows the exact transfer", () => {
    expect(checkTransfer(cfg, intent, tx())).toEqual({ allow: true });
  });

  it.each<[string, Partial<ParsedTransfer>]>([
    ["elf pays the fee", { feePayer: ELF }],
    ["unknown fee payer", { feePayer: "0.0.2" }],
    ["NFT attached", { nftCount: 1 }],
    ["allowance transfer", { hasApprovedTransfers: true }],
    [
      "overpay",
      {
        tokens: [
          { token: USDC, account: ELF, amount: -3_201n },
          { token: USDC, account: SUPPLIER, amount: 3_201n },
        ],
      },
    ],
    [
      "wrong recipient",
      {
        tokens: [
          { token: USDC, account: ELF, amount: -3_200n },
          { token: USDC, account: "0.0.666", amount: 3_200n },
        ],
      },
    ],
    [
      "split to a third party",
      {
        tokens: [
          { token: USDC, account: ELF, amount: -6_400n },
          { token: USDC, account: SUPPLIER, amount: 3_200n },
          { token: USDC, account: "0.0.666", amount: 3_200n },
        ],
      },
    ],
    [
      "extra HBAR drain",
      {
        hbar: [
          { account: ELF, amount: -100n },
          { account: "0.0.666", amount: 100n },
        ],
      },
    ],
    [
      "another token",
      {
        tokens: [
          { token: USDC, account: ELF, amount: -3_200n },
          { token: USDC, account: SUPPLIER, amount: 3_200n },
          { token: "0.0.5", account: ELF, amount: -1n },
          { token: "0.0.5", account: SUPPLIER, amount: 1n },
        ],
      },
    ],
    ["empty transfer", { tokens: [] }],
  ])("denies %s", (_n, patch) => {
    expect(checkTransfer(cfg, intent, tx(patch)).allow).toBe(false);
  });

  it("nets split entries for the same account", () => {
    const split = tx({
      tokens: [
        { token: USDC, account: ELF, amount: -1_600n },
        { token: USDC, account: ELF, amount: -1_600n },
        { token: USDC, account: SUPPLIER, amount: 3_200n },
      ],
    });
    expect(checkTransfer(cfg, intent, split).allow).toBe(true);
  });
});
