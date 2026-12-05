import { readFileSync } from "node:fs";
import { PrivateKey, Transaction, TransferTransaction } from "@hiero-ledger/sdk";
import { checkTransfer, type PolicyConfig, SpendLedger } from "@non/policy";
import { Genome } from "@non/shared";
import type { PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";
import { epochClock } from "../src/config.js";
import {
  buildX402Transfer,
  clientFor,
  normaliseTxId,
  parseTransfer,
  parseTransferBase64,
} from "../src/hedera.js";
import { ModelRegistry } from "../src/models.js";
import { createPolicySigner, PolicyDenied } from "../src/policy-signer.js";
import { legacyHeaderShim, priceFor } from "../src/server.js";
import { riskFlags } from "../src/services/token-brief.js";
import { SupplierRegistry } from "../src/suppliers.js";

const USDC = "0.0.429274";
const ELF = "0.0.1001";
const SELLER = "0.0.2002";
const FEE_PAYER = "0.0.7162784";
const client = clientFor("hedera:testnet");

const policy = (): PolicyConfig => ({
  network: "hedera:testnet",
  payer: ELF,
  tokens: { [USDC]: { perCall: 3000n, perEpoch: 6000n } },
  recipients: new Set([SELLER]),
  feePayers: new Set([FEE_PAYER]),
});

const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements =>
  ({
    scheme: "exact",
    network: "hedera:testnet",
    asset: USDC,
    amount: "3000",
    payTo: SELLER,
    maxTimeoutSeconds: 300,
    extra: { feePayer: FEE_PAYER },
    ...over,
  }) as PaymentRequirements;

describe("hedera transfer building and decoding", () => {
  it("builds exactly the x402 transfer and decodes it back", () => {
    const tx = buildX402Transfer(client, ELF, {
      asset: USDC,
      amount: "3000",
      payTo: SELLER,
      feePayer: FEE_PAYER,
    });
    const p = parseTransfer(tx);
    expect(p.feePayer).toBe(FEE_PAYER);
    expect(p.hbar).toEqual([]);
    expect(p.nftCount).toBe(0);
    expect(p.hasApprovedTransfers).toBe(false);
    expect(p.tokens).toEqual(
      expect.arrayContaining([
        { token: USDC, account: ELF, amount: -3000n },
        { token: USDC, account: SELLER, amount: 3000n },
      ]),
    );
    expect(
      checkTransfer(
        policy(),
        { network: "hedera:testnet", token: USDC, amount: 3000n, payTo: SELLER, epoch: 0 },
        p,
      ),
    ).toEqual({ allow: true });
  });

  it("survives a bytes round trip", () => {
    const tx = buildX402Transfer(client, ELF, {
      asset: "0.0.0",
      amount: "5",
      payTo: SELLER,
      feePayer: FEE_PAYER,
    });
    const p = parseTransferBase64(Buffer.from(tx.toBytes()).toString("base64"));
    expect(p.hbar).toEqual(
      expect.arrayContaining([
        { account: ELF, amount: -5n },
        { account: SELLER, amount: 5n },
      ]),
    );
  });

  it("policy catches a transfer that also moves HBAR out of the elf", () => {
    const tx = new TransferTransaction()
      .addTokenTransfer(USDC, ELF, -3000)
      .addTokenTransfer(USDC, SELLER, 3000)
      .addHbarTransfer(ELF, -1)
      .addHbarTransfer(SELLER, 1);
    tx.setTransactionId(
      buildX402Transfer(client, ELF, {
        asset: USDC,
        amount: "1",
        payTo: SELLER,
        feePayer: FEE_PAYER,
      }).transactionId!,
    );
    const d = checkTransfer(
      policy(),
      { network: "hedera:testnet", token: USDC, amount: 3000n, payTo: SELLER, epoch: 0 },
      parseTransfer(tx.freezeWith(client)),
    );
    expect(d.allow).toBe(false);
  });

  it("normalises both tx id forms", () => {
    expect(normaliseTxId("0.0.5-1700000000-000000001")).toBe("0.0.5@1700000000.000000001");
    expect(normaliseTxId("0.0.5@1700000000.000000001")).toBe("0.0.5@1700000000.000000001");
    expect(() => normaliseTxId("nope")).toThrow();
  });
});

describe("policy signer", () => {
  const key = PrivateKey.generateECDSA();
  const make = (ledger = new SpendLedger(), reserved: unknown[] = []) =>
    createPolicySigner({
      client,
      accountId: ELF,
      key,
      policy: policy(),
      ledger,
      epoch: () => 7,
      onReserved: (i) => reserved.push(i),
    });

  it("signs an allowed payment and reserves it", async () => {
    const reserved: unknown[] = [];
    const ledger = new SpendLedger();
    const b64 = await make(ledger, reserved).createPartiallySignedTransferTransaction(req());
    const tx = Transaction.fromBytes(Buffer.from(b64, "base64"));
    expect(parseTransfer(tx).feePayer).toBe(FEE_PAYER);
    expect([...tx._signedTransactions.list].length).toBeGreaterThan(0);
    expect(reserved).toHaveLength(1);
    expect(ledger.spentIn(7, USDC)).toBe(3000n);
  });

  it.each([
    ["unknown recipient", req({ payTo: "0.0.9999" })],
    ["over per-call cap", req({ amount: "3001" })],
    ["unlisted token", req({ asset: "0.0.123" })],
    ["unknown fee payer", req({ extra: { feePayer: "0.0.42" } })],
    ["fee payer is the elf", req({ extra: { feePayer: ELF } })],
    ["no fee payer", req({ extra: {} })],
    ["wrong network", req({ network: "hedera:mainnet" })],
    [
      "other transfer method",
      req({ extra: { feePayer: FEE_PAYER, assetTransferMethod: "approve" } }),
    ],
  ])("denies: %s", async (_name, r) => {
    const reserved: unknown[] = [];
    await expect(
      make(new SpendLedger(), reserved).createPartiallySignedTransferTransaction(r),
    ).rejects.toBeInstanceOf(PolicyDenied);
    expect(reserved).toHaveLength(0);
  });

  it("enforces the per-epoch cap across calls", async () => {
    const ledger = new SpendLedger();
    const s = make(ledger);
    await s.createPartiallySignedTransferTransaction(req());
    await s.createPartiallySignedTransferTransaction(req());
    await expect(s.createPartiallySignedTransferTransaction(req())).rejects.toBeInstanceOf(
      PolicyDenied,
    );
  });
});

describe("runtime rules", () => {
  const genome = Genome.parse(
    JSON.parse(
      readFileSync(new URL("../../../fleet/genomes/tinsel.json", import.meta.url), "utf8"),
    ),
  );

  it("fleet files parse", () => {
    const suppliers = SupplierRegistry.parse(
      JSON.parse(readFileSync(new URL("../../../fleet/suppliers.json", import.meta.url), "utf8")),
    );
    const ids = new Set(suppliers.map((s) => s.id));
    for (const s of genome.suppliers) expect(ids.has(s)).toBe(true);
    const models = ModelRegistry.load(
      new URL("../../../fleet/models.json", import.meta.url).pathname,
    );
    expect(ids.has(models.get(genome.model).supplier)).toBe(true);
  });

  it("margin rule: cost <= price x (1 - floor), else raise up to the cap, else refuse", () => {
    // price 0.05 USDC = 50000 atomic, floor 0.2 -> cost up to 40000 keeps the base price
    expect(priceFor(genome, 40_000n, 2)).toBe(50_000n);
    // 50000 cost needs 62500 to keep a 20% margin; within 2x
    expect(priceFor(genome, 50_000n, 2)).toBe(62_500n);
    // 80001 would need > 100000 = 2x base: refuse
    expect(priceFor(genome, 80_000n, 2)).toBe(100_000n);
    expect(priceFor(genome, 80_001n, 2)).toBeNull();
  });

  it("epoch clock", () => {
    let now = 1_000_000_000;
    const e = epochClock(1000, 100, () => now);
    expect(e()).toBe(9_990);
    now = 999_000;
    expect(() => e()).toThrow();
  });
});

describe("legacy x402 header shim", () => {
  it("maps X-PAYMENT in and mirrors PAYMENT-RESPONSE out", () => {
    const set: Record<string, unknown> = {};
    const reqObj = { headers: { "x-payment": "abc" } } as never as Parameters<
      typeof legacyHeaderShim
    >[0];
    const res = {
      setHeader: (n: string, v: unknown) => {
        set[n] = v;
        return res;
      },
    } as never as Parameters<typeof legacyHeaderShim>[1];
    let called = false;
    legacyHeaderShim(reqObj, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(reqObj.headers["payment-signature"]).toBe("abc");
    res.setHeader("PAYMENT-RESPONSE", "r");
    expect(set).toEqual({ "PAYMENT-RESPONSE": "r", "X-PAYMENT-RESPONSE": "r" });
  });
});

describe("risk flags", () => {
  const base = {
    token_id: "0.0.5",
    name: "T",
    symbol: "T",
    type: "FUNGIBLE_COMMON",
    decimals: "2",
    total_supply: "100",
    max_supply: "0",
    treasury_account_id: "0.0.6",
    created_timestamp: "1000.000000000",
    supply_type: "FINITE",
    deleted: false,
    admin_key: null,
    freeze_key: null,
    wipe_key: null,
    supply_key: null,
    pause_key: null,
    pause_status: "NOT_APPLICABLE",
    kyc_key: null,
    fee_schedule_key: null,
    custom_fees: null,
  };
  it("clean old token has no flags", () => {
    expect(
      riskFlags(base as never, 1000 + 8 * 86_400, { treasury: "0.1000", top10: "0.4000" }),
    ).toEqual([]);
  });
  it("flags keys, newness and concentration", () => {
    const t = {
      ...base,
      admin_key: { key: "x" },
      supply_key: { key: "y" },
      supply_type: "INFINITE",
    };
    expect(riskFlags(t as never, 1000, { treasury: "0.9000", top10: null })).toEqual([
      "ADMIN_KEY",
      "SUPPLY_KEY_MINTABLE",
      "NEW_TOKEN_UNDER_7_DAYS",
      "TREASURY_OVER_50_PCT",
    ]);
  });
});
