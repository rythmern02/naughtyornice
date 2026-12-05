import { type LedgerMessage, signLedgerMessage } from "@non/shared";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  type CheckoutPayment,
  type CheckoutSource,
  type LedgerSource,
  type MirrorTransaction,
  reconcile,
  type TopicMessage,
} from "../src/reconcile.js";

const USDC = "0.0.429274";
const ELF = "0.0.1001";
const BUYER = "0.0.3003";
const SELLER = "0.0.2002";
const NAME = "tinsel.elves.naughtyornice.eth";
const H = (c: string) => `0x${c.repeat(64)}` as const;
const elfKey = privateKeyToAccount(generatePrivateKey());
const otherKey = privateKeyToAccount(generatePrivateKey());

function usdcTx(
  id: string,
  from: string,
  to: string,
  amount: bigint,
  over: Partial<MirrorTransaction> = {},
): MirrorTransaction {
  return {
    transactionId: id,
    consensusTimestamp: "1796479279.873362104",
    result: "SUCCESS",
    name: "CRYPTOTRANSFER",
    nonce: 0,
    scheduled: false,
    transfers: [
      { account: "0.0.7162784", amount: -100n },
      { account: "0.0.802", amount: 100n },
    ],
    tokenTransfers: [
      { tokenId: USDC, account: from, amount: -amount },
      { tokenId: USDC, account: to, amount },
    ],
    ...over,
  };
}

function source(lines: string[], txs: Record<string, MirrorTransaction[]>): LedgerSource {
  return {
    async *topicMessages() {
      for (const [i, body] of lines.entries()) {
        yield {
          sequenceNumber: i + 1,
          consensusTimestamp: `17964800${i}.000000000`,
          body,
          chunked: false,
        } as TopicMessage;
      }
    },
    async transactions(id) {
      return txs[id] ?? [];
    },
    async ecdsaSigner(acct) {
      return acct === ELF ? elfKey.address : null;
    },
  };
}

const revenue = (txId: string, amount = "0.050000") =>
  ({
    v: 1,
    type: "REVENUE",
    elf: NAME,
    epoch: 0,
    counterparty: BUYER,
    amount,
    token: "USDC",
    hederaTxId: txId,
    service: "token-brief",
    requestHash: H("a"),
    responseHash: H("b"),
  }) as const;
const cost = (txId: string) =>
  ({
    v: 1,
    type: "COST",
    elf: NAME,
    epoch: 0,
    counterparty: SELLER,
    amount: "0.003000",
    token: "USDC",
    hederaTxId: txId,
    category: "input",
    service: "token-brief",
    requestHash: H("c"),
    responseHash: H("d"),
  }) as const;

const sign = async (m: Omit<LedgerMessage, "sig">, key = elfKey) =>
  JSON.stringify(await signLedgerMessage(m as never, key));
const fleet = [{ name: NAME, hederaAccountId: ELF }];
const T1 = "0.0.7162784@1796479271.291450091";
const T2 = "0.0.7162784@1796479272.000000001";
const M1 = "0.0.7162784-1796479271-291450091";
const M2 = "0.0.7162784-1796479272-000000001";

describe("reconcile", () => {
  it("matches signed REVENUE and COST lines to exact transfers", async () => {
    const r = await reconcile({
      source: source([await sign(revenue(T1)), await sign(cost(T2))], {
        [M1]: [usdcTx(M1, BUYER, ELF, 50_000n)],
        [M2]: [usdcTx(M2, ELF, SELLER, 3_000n)],
      }),
      topicId: "0.0.5",
      network: "hedera:testnet",
      fleet,
    });
    expect(r.results.filter((x) => !x.ok)).toEqual([]);
    expect(r.matchedBp).toBe(10_000);
  });

  it.each([
    [
      "wrong amount",
      async () => sign(revenue(T1, "0.040000")),
      { [M1]: [usdcTx(M1, BUYER, ELF, 50_000n)] },
      /amounts differ/,
    ],
    [
      "wrong direction",
      async () => sign(revenue(T1)),
      { [M1]: [usdcTx(M1, ELF, BUYER, 50_000n)] },
      /amounts differ/,
    ],
    ["missing tx", async () => sign(revenue(T1)), {}, /not found/],
    [
      "failed tx",
      async () => sign(revenue(T1)),
      { [M1]: [usdcTx(M1, BUYER, ELF, 50_000n, { result: "INSUFFICIENT_TOKEN_BALANCE" })] },
      /result/,
    ],
    [
      "foreign signer",
      async () => sign(revenue(T1), otherKey),
      { [M1]: [usdcTx(M1, BUYER, ELF, 50_000n)] },
      /not the elf/,
    ],
    [
      "tampered line",
      async () => (await sign(revenue(T1))).replace("0.050000", "0.060000"),
      { [M1]: [usdcTx(M1, BUYER, ELF, 60_000n)] },
      /not the elf|bad signature/,
    ],
    ["not json", async () => "hello", {}, /not JSON/],
    ["schema", async () => JSON.stringify({ v: 1, type: "REVENUE" }), {}, /schema/],
  ])("rejects: %s", async (_n, line, txs, reason) => {
    const r = await reconcile({
      source: source([await line()], txs as never),
      topicId: "0.0.5",
      network: "hedera:testnet",
      fleet,
    });
    expect(r.matched).toBe(0);
    const res = r.results[0]!;
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(reason);
  });

  it("rejects a second line claiming the same transaction", async () => {
    const line = await sign(revenue(T1));
    const r = await reconcile({
      source: source([line, line], { [M1]: [usdcTx(M1, BUYER, ELF, 50_000n)] }),
      topicId: "0.0.5",
      network: "hedera:testnet",
      fleet,
    });
    expect(r.matched).toBe(1);
    expect(r.results[1]).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/already claimed/),
    });
  });

  it("rejects lines from elves outside the fleet", async () => {
    const r = await reconcile({
      source: source([await sign(revenue(T1))], { [M1]: [usdcTx(M1, BUYER, ELF, 50_000n)] }),
      topicId: "0.0.5",
      network: "hedera:testnet",
      fleet: [],
    });
    expect(r.results[0]).toMatchObject({ ok: false, reason: "elf not in fleet registry" });
  });
});

describe("reconcile: Sepolia checkout revenue", () => {
  const SUSDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as const;
  const PAYER = "0x00000000000000000000000000000000000000b1" as const;
  const TX = H("e");
  const line = (over: Record<string, unknown> = {}) =>
    ({
      v: 1,
      type: "REVENUE",
      elf: NAME,
      epoch: 0,
      chain: "eip155:11155111",
      counterparty: PAYER,
      amount: "0.297740",
      token: "USDC",
      txHash: TX,
      service: "token-brief",
      requestHash: H("a"),
      responseHash: H("b"),
      ...over,
    }) as const;
  const checkouts = (
    paid: Partial<CheckoutPayment>[],
    status = "success" as const,
  ): CheckoutSource => ({
    usdc: SUSDC,
    async payments(hash) {
      if (hash !== TX) return { status: "missing", timestamp: 0, paid: [] };
      return {
        status,
        timestamp: 1796500000,
        paid: paid.map((p) => ({
          elf: elfKey.address,
          payer: PAYER,
          tokenOut: SUSDC,
          amountOut: 297_740n,
          ref: H("a"),
          ...p,
        })),
      };
    },
  });
  const run = async (lines: string[], c?: CheckoutSource) =>
    reconcile({
      source: source(lines, {}),
      topicId: "0.0.5",
      network: "hedera:testnet",
      fleet,
      checkouts: c,
    });

  it("matches a line to an ElfCheckout Paid event", async () => {
    const r = await run([await sign(line())], checkouts([{}]));
    expect(r.results[0]).toMatchObject({
      ok: true,
      chain: "eip155:11155111",
      hederaTxId: TX,
      txConsensusTimestamp: "1796500000.000000000",
    });
  });

  it.each([
    ["another elf was paid", { elf: otherKey.address }],
    ["another payer", { payer: "0x00000000000000000000000000000000000000b2" }],
    ["another amount", { amountOut: 297_739n }],
    ["another request", { ref: H("f") }],
    ["paid in another token", { tokenOut: "0x00000000000000000000000000000000000000c1" }],
  ])("rejects a line when %s", async (_n, over) => {
    const r = await run([await sign(line())], checkouts([over as Partial<CheckoutPayment>]));
    expect(r.results[0]).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/no ElfCheckout payment/),
    });
  });

  it("rejects reverted and unknown transactions, double claims and a missing source", async () => {
    expect(
      (await run([await sign(line())], checkouts([{}], "reverted" as never))).results[0],
    ).toMatchObject({
      ok: false,
      reason: "transaction reverted",
    });
    expect(
      (await run([await sign(line({ txHash: H("9") }))], checkouts([{}]))).results[0],
    ).toMatchObject({
      ok: false,
      reason: "transaction missing",
    });
    const twice = await run([await sign(line()), await sign(line())], checkouts([{}]));
    expect(twice.results[1]).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/already claimed/),
    });
    expect((await run([await sign(line())])).results[0]).toMatchObject({
      ok: false,
      reason: "no Sepolia source configured",
    });
  });

  it("rejects a line signed by another key", async () => {
    const r = await run([await sign(line(), otherKey)], checkouts([{}]));
    expect(r.results[0]).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not the elf's/),
    });
  });
});
