import type { AddressInfo } from "node:net";
import { canonicalHash, Genome } from "@non/shared";
import { getAddress, type Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { ModelRegistry } from "../src/models.js";
import { type CheckoutPaid, createElfApp } from "../src/server.js";

const models = ModelRegistry.load(new URL("../../../fleet/models.json", import.meta.url).pathname);
const genome = Genome.parse({
  v: 1,
  service: "token-brief",
  price_usdc: "0.01",
  model: "rhizo-inference:nvidia/nemotron-3-super-120b",
  prompt_variant: "t",
  suppliers: [],
  max_input_spend_per_call: "0.02",
  pay_in: "0x00010000020128140000000000000000000000000000000000068cda",
  floor_margin: "0.2",
});
const ELF = "0x00000000000000000000000000000000000000e1" as const;
const PAYER = "0x00000000000000000000000000000000000000b1" as const;
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as const;
const TX = `0x${"ab".repeat(32)}` as Hex;
/** A service with no paid inputs, so the price is the genome price (10000 atomic). */
const service = {
  name: "token-brief",
  path: "/token-brief",
  usage: "?token=<HBAR>",
  description: "test",
  parseInput: () => ({ ok: true, input: {} }),
  plan: () => [],
  run: async () => ({ answer: 42 }),
};
const reqHash = canonicalHash({
  method: "GET",
  path: "/elves/tinsel/token-brief",
  query: { token: "HBAR" },
}) as Hex;

let closeAll: Array<() => void> = [];
afterEach(() => {
  for (const c of closeAll) c();
  closeAll = [];
});

async function serve(paid: Partial<CheckoutPaid>[], status: "success" | "reverted" = "success") {
  const lines: Array<Record<string, unknown>> = [];
  const app = createElfApp({
    name: "tinsel.elves.naughtyornice.eth",
    basePath: "/elves/tinsel",
    network: "hedera:testnet",
    accountId: "0.0.1001",
    genome,
    service: service as never,
    publicUrl: "https://x.example/elves/tinsel",
    ledgerTopicId: "0.0.5",
    decisionsTopicId: "0.0.6",
    facilitatorUrls: ["http://127.0.0.1:1"],
    mirror: {} as never,
    buyer: { isSuspended: () => false } as never,
    writer: { write: async (l: Record<string, unknown>) => lines.push(l) } as never,
    decisions: { write: async () => {} } as never,
    suppliers: [],
    inferenceSuppliers: new Map(),
    models,
    balance: {
      mode: "normal",
      balance: 1_000_000n,
      hbar: null,
      hbarShort: false,
      refresh: async () => 0n,
    } as never,
    maxPriceMultiple: 2,
    identity: { registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: 505 },
    checkout: {
      contract: "0x2a0A9fffc41866a70999460a77AA4ef48eEBF8A3",
      usdc: USDC,
      elfAddress: ELF,
      payments: async (tx) => ({
        status: tx === TX ? status : "missing",
        paid: paid.map((p) => ({
          elf: ELF,
          payer: PAYER,
          tokenOut: USDC,
          amountOut: 10_000n,
          ref: reqHash,
          ...p,
        })),
      }),
    },
    epoch: () => 3,
    now: () => new Date(),
    log: () => {},
  });
  const s = app.listen(0);
  await new Promise((r) => s.once("listening", r));
  closeAll.push(() => s.close());
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}/elves/tinsel`;
  const call = (tx: string = TX) =>
    fetch(`${base}/token-brief?token=HBAR`, { headers: { "X-CHECKOUT-TX": tx } });
  return { base, call, lines };
}

describe("Sepolia checkout payments", () => {
  it("serves a paid request and logs a Sepolia REVENUE line", async () => {
    const e = await serve([{}]);
    const r = await e.call();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ answer: 42, requestHash: reqHash });
    expect(JSON.parse(r.headers.get("x-non-receipt") ?? "{}")).toMatchObject({
      txHash: TX,
      chain: "eip155:11155111",
    });
    expect(e.lines).toEqual([
      expect.objectContaining({
        type: "REVENUE",
        chain: "eip155:11155111",
        counterparty: getAddress(PAYER),
        amount: "0.010000",
        token: "USDC",
        txHash: TX,
        requestHash: reqHash,
        epoch: 3,
      }),
    ]);
  });

  it("a payment is used once", async () => {
    const e = await serve([{}]);
    expect((await e.call()).status).toBe(200);
    expect((await e.call()).status).toBe(409);
    expect(e.lines).toHaveLength(1);
  });

  it.each([
    ["paid to another elf", { elf: "0x00000000000000000000000000000000000000e2" }],
    ["paid for another request", { ref: `0x${"cd".repeat(32)}` }],
    ["paid in another token", { tokenOut: "0x00000000000000000000000000000000000000c1" }],
    ["paid less than the price", { amountOut: 9_999n }],
  ])("402 when %s, and nothing is logged", async (_n, over) => {
    const e = await serve([over as Partial<CheckoutPaid>]);
    const r = await e.call();
    expect(r.status).toBe(402);
    expect(await r.json()).toMatchObject({ requestHash: reqHash });
    expect(e.lines).toHaveLength(0);
  });

  it("402 for a reverted or unknown tx; 400 for a malformed one", async () => {
    expect((await (await serve([{}], "reverted")).call()).status).toBe(402);
    expect((await (await serve([{}])).call(`0x${"ef".repeat(32)}`)).status).toBe(402);
    expect((await (await serve([{}])).call("0x1234")).status).toBe(400);
  });

  it("the card tells buyers how to pay on Sepolia", async () => {
    const e = await serve([]);
    const card = (await (await fetch(e.base)).json()) as Record<string, unknown>;
    expect(card.checkout).toMatchObject({
      chain: "eip155:11155111",
      contract: "0x2a0A9fffc41866a70999460a77AA4ef48eEBF8A3",
      payTo: ELF,
      label: "tinsel",
      header: "X-CHECKOUT-TX",
    });
  });
});

describe("ERC-8004 identity", () => {
  it("serves the registration file at the agentURI and shows the binding on the card", async () => {
    const e = await serve([]);
    const reg = (await (await fetch(`${e.base}/registration.json`)).json()) as Record<
      string,
      never
    >;
    expect(reg).toMatchObject({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: "tinsel.elves.naughtyornice.eth",
      image: "https://x.example/site/elf.svg",
      x402Support: true,
      active: true,
      registrations: [
        { agentId: 505, agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e" },
      ],
    });
    const card = (await (await fetch(e.base)).json()) as Record<string, unknown>;
    expect(card.erc8004).toEqual({
      agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e",
      agentId: 505,
      agentURI: "https://x.example/elves/tinsel/registration.json",
    });
  });
});
