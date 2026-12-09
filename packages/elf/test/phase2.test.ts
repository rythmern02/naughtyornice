import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpendLedger } from "@non/policy";
import { canonicalJson, Genome, signLedgerMessage } from "@non/shared";
import express from "express";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BalanceMonitor, type Mode } from "../src/balance.js";
import { Buyer } from "../src/buyer.js";
import { workerEnv } from "../src/fleet-main.js";
import { HcsWriter } from "../src/ledger.js";
import { ModelRegistry } from "../src/models.js";
import { createElfApp, modelFor, planCost } from "../src/server.js";
import { analyseBytecode, contractRiskFlags } from "../src/services/contract-explainer.js";
import {
  counterpartyCheckService,
  counterpartyVerdict,
  isPublicHost,
} from "../src/services/counterparty-check.js";
import { SERVICE_DEFS } from "../src/services/index.js";
import { leanFrom } from "../src/services/news-to-signal.js";
import { Job, plainText, RequiredInputUnavailable } from "../src/services/types.js";
import { restoreSpend } from "../src/spend.js";
import type { Supplier } from "../src/suppliers.js";

const fleetFile = (p: string) => new URL(`../../../fleet/${p}`, import.meta.url).pathname;
const models = ModelRegistry.load(fleetFile("models.json"));
const sup = (id: string, provides: Supplier["provides"], maxAmount = "3000"): Supplier => ({
  id,
  name: id,
  ens: null,
  provides,
  url: `https://${id}.example/x`,
  method: "GET",
  network: "hedera:testnet",
  payTo: "0.0.2002",
  asset: "0.0.429274",
  maxAmount,
  source: "test",
});

describe("bytecode analysis", () => {
  it("reads PUSH4 selectors and opcodes, never PUSH data as opcodes", () => {
    // PUSH4 a9059cbb, PUSH1 ff (data, not SELFDESTRUCT), DELEGATECALL, STOP
    const a = analyseBytecode("0x63a9059cbb60fff400");
    expect(a.selectors).toEqual(["0xa9059cbb"]);
    expect(a.hasSelfdestruct).toBe(false);
    expect(a.hasDelegatecall).toBe(true);
    expect(analyseBytecode("0x00ff").hasSelfdestruct).toBe(true);
    // bytes after INVALID (metadata trailer) are ignored
    expect(analyseBytecode("0x00feff").hasSelfdestruct).toBe(false);
  });

  it("flags admin keys, proxies, unverified source and privileged functions", () => {
    const bytecode = analyseBytecode("0x00");
    expect(
      contractRiskFlags({
        bytecode,
        adminKey: true,
        proxyImplementation: "0x1",
        verified: false,
        functions: ["mint(address,uint256)", "pause()"],
      }),
    ).toEqual([
      "HEDERA_ADMIN_KEY",
      "EIP1967_PROXY",
      "UNVERIFIED_SOURCE",
      "MINT_FUNCTION",
      "PAUSABLE",
    ]);
  });
});

describe("counterparty check", () => {
  const facts = {
    quoteFound: true,
    payTo: "0.0.5",
    network: "hedera:testnet",
    identityTier: "bound",
    outcomes: {},
    agentId: "1",
    ens: null,
    reputation: { count: 3, average: "80" },
    accountAgeDays: 30,
    paymentsIn7d: 12,
    distinctPayers7d: 5,
  };
  it("verdict is a fixed function of facts", () => {
    expect(counterpartyVerdict(facts).verdict).toBe("trusted");
    expect(counterpartyVerdict({ ...facts, identityTier: "unbound" }).verdict).toBe("caution");
    expect(counterpartyVerdict({ ...facts, accountAgeDays: 2 }).verdict).toBe("caution");
    expect(
      counterpartyVerdict({ ...facts, reputation: { count: 2, average: "-10" } }).verdict,
    ).toBe("avoid");
    expect(counterpartyVerdict({ ...facts, quoteFound: false }).verdict).toBe("avoid");
  });

  it("refuses internal targets", () => {
    for (const h of [
      "localhost",
      "127.0.0.1",
      "10.0.0.2",
      "::1",
      "metadata.internal",
      "printer.local",
      "intranet",
    ]) {
      expect(isPublicHost(h)).toBe(false);
    }
    expect(isPublicHost("api.paidcheck.dev")).toBe(true);
    const parse = (target: string) =>
      counterpartyCheckService.parseInput({ query: { target } } as never);
    expect(parse("http://example.com/x").ok).toBe(false);
    expect(parse("https://169.254.169.254/latest").ok).toBe(false);
    expect(parse("https://usevouch.fly.dev/v1/price").ok).toBe(true);
  });
});

describe("news lean", () => {
  const h = [{ title: "t", link: "https://e.com/a", publishedAt: "2026-12-01T00:00:00Z" }];
  it("maps stance to a lean, abstains without evidence", () => {
    expect(leanFrom({ asset: "HBAR", stance: "bullish", confidence: 0.734, headlines: h })).toEqual(
      { lean: "YES", confidence: 0.73 },
    );
    expect(leanFrom({ asset: "HBAR", stance: "bearish", confidence: 0.31, headlines: h })).toEqual({
      lean: "NO",
      confidence: 0.31,
    });
    expect(leanFrom({ asset: "HBAR", stance: "neutral", confidence: 0.9, headlines: h }).lean).toBe(
      "ABSTAIN",
    );
    expect(leanFrom({ asset: "HBAR", stance: "bullish", confidence: 0.9, headlines: [] })).toEqual({
      lean: "ABSTAIN",
      confidence: 0,
    });
  });
});

describe("model output", () => {
  it("unwraps JSON-wrapped prose and code fences", () => {
    expect(plainText('{"token":"HBAR","riskBrief":"HBAR is fine."}')).toBe("HBAR is fine.");
    expect(plainText("```\nHello\n```")).toBe("Hello");
    expect(plainText("x".repeat(2000)).length).toBe(1200);
  });
});

describe("adaptive runtime", () => {
  const genome = Genome.parse(JSON.parse(readFileSync(fleetFile("genomes/tinsel.json"), "utf8")));

  it("low balance switches to the supplier's cheapest model, small tier first", () => {
    expect(modelFor(genome, models, "normal").id).toBe(genome.model);
    const low = modelFor(genome, models, "low-balance");
    expect(low.supplier).toBe(models.get(genome.model).supplier);
    expect(low.tier).toBe("small");
  });

  it("low balance drops optional inputs from the cost", () => {
    const plan = [
      { supplier: sup("price", "price", "3000"), category: "input" as const, optional: false },
      {
        supplier: sup("rhizo", "inference", "3000"),
        category: "inference" as const,
        optional: true,
      },
    ];
    const m = models.get(genome.model);
    expect(planCost(plan, "normal", m)).toBe(6000n);
    expect(planCost(plan, "low-balance", m)).toBe(3000n);
  });

  it("mode thresholds: zero stops, below threshold is low-balance", () => {
    const b = new BalanceMonitor({
      mirror: {} as never,
      accountId: "0.0.1",
      tokenId: "0.0.2",
      lowAtomic: 250_000n,
      log: () => {},
    });
    expect(b.mode).toBe("normal"); // unknown balance never stops a funded elf
    expect(b.modeFor(0n)).toBe("stopped");
    expect(b.modeFor(249_999n)).toBe("low-balance");
    expect(b.modeFor(250_000n)).toBe("normal");
  });

  it("tracks HBAR: below the minimum the elf is short; unknown is not short", async () => {
    const mirror = (tinybar: number) => ({
      get: async (path: string) =>
        path.includes("/tokens")
          ? { tokens: [{ token_id: "0.0.2", balance: 1 }] }
          : { balance: { balance: tinybar } },
    });
    const mk = (tinybar: number) =>
      new BalanceMonitor({
        mirror: mirror(tinybar) as never,
        accountId: "0.0.1",
        tokenId: "0.0.2",
        lowAtomic: 250_000n,
        minHbarTinybar: 10_000_000n,
        log: () => {},
      });
    const low = mk(9_999_999);
    expect(low.hbarShort).toBe(false);
    await low.refresh();
    expect(low.hbarShort).toBe(true);
    const ok = mk(10_000_000);
    await ok.refresh();
    expect(ok.hbarShort).toBe(false);
    expect(ok.hbar).toBe(10_000_000n);
  });

  it("a job skips optional inputs at low balance and fails on a missing required one", async () => {
    const buyer = {
      isSuspended: () => false,
      buy: async () => ({ data: { price: 1 }, hederaTxId: "0.0.1@1.000000001" }),
    };
    const job = (mode: Exclude<Mode, "stopped">) =>
      new Job({
        service: "token-brief",
        mode,
        buyer: buyer as never,
        mirror: {} as never,
        model: null,
        inferenceSupplier: null,
        supplierFor: () => null,
        now: () => new Date(),
        fetchImpl: fetch,
      });
    const low = job("low-balance");
    expect(
      await low.buy(sup("p", "price"), {}, { parse: (x: unknown) => x } as never, {
        optional: true,
      }),
    ).toBeNull();
    expect(low.decisions).toEqual([{ supplier: "p", action: "skipped", reason: "low-balance" }]);
    const normal = job("normal");
    expect(
      await normal.buy(sup("p", "price"), {}, { parse: (x: unknown) => x } as never, {
        optional: true,
      }),
    ).not.toBeNull();
    expect(normal.decisions[0]).toMatchObject({ action: "bought", reason: "optional" });
    await expect(normal.buy(null, {}, {} as never, { optional: false })).rejects.toBeInstanceOf(
      RequiredInputUnavailable,
    );
  });
});

describe("no lost lines", () => {
  it("replays journaled messages that never reached HCS, once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "non-"));
    const path = join(dir, "j.jsonl");
    writeFileSync(
      path,
      [
        canonicalJson({ state: "signed", key: "0xa", msg: { n: 1, sig: "s" } }),
        canonicalJson({ state: "submitted", key: "0xa" }),
        canonicalJson({ state: "signed", key: "0xb", msg: { n: 2, sig: "s" } }),
        '{"state":"sig', // torn line from a crash
      ].join("\n"),
    );
    const sent: string[] = [];
    const w = new HcsWriter<{ n: number; sig: string }>({
      client: {} as never,
      topicId: "0.0.1",
      journalPath: path,
      label: "t",
      log: () => {},
      submit: async (m) => {
        sent.push(m);
        return { txId: "x", sequenceNumber: String(sent.length) };
      },
    });
    await w.flush(2_000);
    expect(sent).toEqual([canonicalJson({ n: 2, sig: "s" })]);
  });

  it("restores this epoch's spend from journaled COST lines", async () => {
    const acct = privateKeyToAccount(generatePrivateKey());
    const line = (epoch: number) =>
      signLedgerMessage(
        {
          v: 1,
          type: "COST",
          elf: "tinsel.elves.naughtyornice.eth",
          epoch,
          counterparty: "0.0.2002",
          amount: "0.003000",
          token: "USDC",
          hederaTxId: "0.0.1@1.000000001",
          category: "input",
          requestHash: `0x${"a".repeat(64)}`,
        },
        acct,
      );
    const dir = mkdtempSync(join(tmpdir(), "non-"));
    const path = join(dir, "l.jsonl");
    writeFileSync(
      path,
      [await line(4), await line(4), await line(3)]
        .map((m) => canonicalJson({ state: "signed", key: "k", msg: m as never }))
        .join("\n"),
    );
    const ledger = new SpendLedger();
    expect(restoreSpend(ledger, path, 4, "hedera:testnet", "0.0.429274")).toBe(2);
    expect(ledger.spentIn(4, "0.0.429274")).toBe(6000n);
  });
});

describe("fleet isolation", () => {
  it("a worker sees only its own key", () => {
    const parent = {
      ELF_TINSEL_PRIVATE_KEY: "aa",
      ELF_HOLLY_PRIVATE_KEY: "bb",
      SEPOLIA_DEPLOYER_PRIVATE_KEY: "cc",
      HEDERA_NETWORK: "hedera:testnet",
    };
    const env = workerEnv(
      {
        name: "holly.elves.naughtyornice.eth",
        hederaAccountId: "0.0.7",
        decisionsTopicId: "0.0.8",
      },
      1,
      parent,
      { basePort: 9400, publicUrl: "https://x.example", genomeDir: "fleet/genomes" },
    );
    expect(env.ELF_PRIVATE_KEY).toBe("bb");
    expect(Object.values(env)).not.toContain("aa");
    expect(Object.values(env)).not.toContain("cc");
    expect(env.ELF_BASE_PATH).toBe("/elves/holly");
    expect(env.PUBLIC_URL).toBe("https://x.example/elves/holly");
    expect(env.PORT).toBe("9401");
    expect(() =>
      workerEnv(
        {
          name: "ivy.elves.naughtyornice.eth",
          hederaAccountId: "0.0.9",
          decisionsTopicId: "0.0.10",
        },
        2,
        parent,
        { basePort: 1, publicUrl: "https://x.example", genomeDir: "g" },
      ),
    ).toThrow(/ELF_IVY_PRIVATE_KEY/);
  });
});

describe("elf HTTP: pricing and refusals happen before payment", () => {
  let facilitator: ReturnType<express.Express["listen"]>;
  let facilitatorUrl = "";
  beforeAll(async () => {
    const f = express();
    f.get("/supported", (_q, r) => {
      r.json({
        kinds: [
          {
            x402Version: 2,
            scheme: "exact",
            network: "hedera:testnet",
            extra: { feePayer: "0.0.7162784" },
          },
        ],
        extensions: [],
        signers: {},
      });
    });
    facilitator = f.listen(0);
    await new Promise((r) => facilitator.once("listening", r));
    facilitatorUrl = `http://127.0.0.1:${(facilitator.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    facilitator.close();
  });

  const genome = Genome.parse({
    v: 1,
    service: "token-brief",
    price_usdc: "0.01",
    model: "rhizo-inference:nvidia/nemotron-3-super-120b",
    prompt_variant: "t",
    suppliers: ["vouch-price"],
    max_input_spend_per_call: "0.02",
    pay_in: "0x00010000020128140000000000000000000000000000000000068cda",
    floor_margin: "0.2",
  });
  const serve = async (opts: {
    mode: Mode;
    balance: bigint | null;
    priceCap?: string;
    suspended?: string;
    hbarShort?: boolean;
  }) => {
    const app = createElfApp({
      name: "tinsel.elves.naughtyornice.eth",
      basePath: "/elves/tinsel",
      network: "hedera:testnet",
      accountId: "0.0.1001",
      genome,
      service: SERVICE_DEFS["token-brief"],
      publicUrl: "https://x.example/elves/tinsel",
      ledgerTopicId: "0.0.5",
      decisionsTopicId: "0.0.6",
      facilitatorUrls: [facilitatorUrl],
      mirror: {} as never,
      buyer: { isSuspended: (id: string) => id === opts.suspended } as never,
      writer: {} as never,
      decisions: {} as never,
      suppliers: [sup("vouch-price", "price", opts.priceCap ?? "3000")],
      inferenceSuppliers: new Map([["rhizo-inference", sup("rhizo-inference", "inference")]]),
      models,
      balance: {
        mode: opts.mode,
        balance: opts.balance,
        hbar: null,
        hbarShort: opts.hbarShort ?? false,
        refresh: async () => 0n,
      } as never,
      maxPriceMultiple: 2,
      epoch: () => 0,
      now: () => new Date(),
      log: () => {},
    });
    const s = app.listen(0);
    await new Promise((r) => s.once("listening", r));
    return {
      base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/elves/tinsel`,
      close: () => s.close(),
    };
  };
  const quote = (r: Response) =>
    JSON.parse(Buffer.from(r.headers.get("payment-required") ?? "", "base64").toString())
      .accepts[0];

  it("400 on bad input, 402 at genome price when the margin holds", async () => {
    const e = await serve({ mode: "normal", balance: 1_000_000n });
    expect((await fetch(`${e.base}/token-brief?token=no-pe!`)).status).toBe(400);
    // HBAR: price input 3000 + inference 3000 = 6000 <= 10000 * 0.8
    const r = await fetch(`${e.base}/token-brief?token=HBAR`);
    expect(r.status).toBe(402);
    expect(quote(r)).toMatchObject({ amount: "10000", payTo: "0.0.1001", asset: "0.0.429274" });
    const card = (await (await fetch(e.base)).json()) as { endpoint: string };
    expect(card.endpoint).toBe(
      "https://x.example/elves/tinsel/token-brief?token=<HBAR|0.0.N|SYMBOL>",
    );
    e.close();
  });

  it("raises the price when inputs cost more, refuses past the cap", async () => {
    const dear = await serve({ mode: "normal", balance: 1_000_000n, priceCap: "7000" });
    // 7000 + 3000 = 10000 needs 12500 for a 20% margin (cap 20000)
    expect(quote(await fetch(`${dear.base}/token-brief?token=HBAR`)).amount).toBe("12500");
    dear.close();
    const tooDear = await serve({ mode: "normal", balance: 1_000_000n, priceCap: "14000" });
    expect((await fetch(`${tooDear.base}/token-brief?token=HBAR`)).status).toBe(503);
    tooDear.close();
  });

  it("refuses before payment when a required supplier is suspended", async () => {
    const e = await serve({ mode: "normal", balance: 1_000_000n, suspended: "vouch-price" });
    const r = await fetch(`${e.base}/token-brief?token=HBAR`);
    expect(r.status).toBe(503);
    expect(r.headers.get("payment-required")).toBeNull();
    e.close();
    const ok = await serve({ mode: "normal", balance: 1_000_000n, suspended: "rhizo-inference" });
    expect((await fetch(`${ok.base}/token-brief?token=HBAR`)).status).toBe(402); // optional input only
    ok.close();
  });

  it("low balance drops the optional model from the price; zero stops serving; short balance refuses", async () => {
    const low = await serve({ mode: "low-balance", balance: 10_000n, priceCap: "9000" });
    // only the required price input (9000) counts: 9000 needs 11250
    expect(quote(await fetch(`${low.base}/token-brief?token=HBAR`)).amount).toBe("11250");
    low.close();
    const stopped = await serve({ mode: "stopped", balance: 0n });
    expect((await fetch(`${stopped.base}/token-brief?token=HBAR`)).status).toBe(503);
    stopped.close();
    const short = await serve({ mode: "normal", balance: 5_000n });
    expect((await fetch(`${short.base}/token-brief?token=HBAR`)).status).toBe(503);
    short.close();
  });

  it("refuses before payment when the elf cannot pay HCS fees to log the sale", async () => {
    const e = await serve({ mode: "normal", balance: 1_000_000n, hbarShort: true });
    const r = await fetch(`${e.base}/token-brief?token=HBAR`);
    expect(r.status).toBe(503);
    expect(r.headers.get("payment-required")).toBeNull();
    e.close();
  });
});

describe("fleet genomes", () => {
  const dir = fleetFile("genomes");
  const registry = new Map(
    (JSON.parse(readFileSync(fleetFile("suppliers.json"), "utf8")) as Supplier[]).map((s) => [
      s.id,
      s,
    ]),
  );
  const PROVIDES: Record<string, Supplier["provides"] | null> = {
    "token-brief": "price",
    "counterparty-check": "identity",
    "news-to-signal": "news",
    "contract-explainer": null,
  };
  it.each(readdirSync(dir).filter((f) => f.endsWith(".json")))(
    "%s keeps its margin at its own price",
    (f) => {
      const g = Genome.parse(JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
      const m = models.get(g.model);
      const inputs = g.suppliers.map((id) => registry.get(id) as Supplier);
      const need = PROVIDES[g.service];
      if (need) expect(inputs.map((s) => s.provides)).toContain(need);
      const caps = Math.round(Number(g.max_input_spend_per_call) * 1e6);
      for (const s of inputs) expect(Number(s.maxAmount)).toBeLessThanOrEqual(caps);
      const plan = [
        ...inputs.map((s) => ({ supplier: s, category: "input" as const, optional: false })),
        {
          supplier: registry.get(m.supplier) as Supplier,
          category: "inference" as const,
          optional: true,
        },
      ];
      const cost = planCost(plan, "normal", m);
      expect(Number(cost)).toBeLessThanOrEqual(
        Number(g.price_usdc) * 1e6 * (1 - Number(g.floor_margin)),
      );
    },
  );
});

describe("payments whose call failed after signing", () => {
  const supplier = sup("vouch-price", "price");
  const requirements = {
    x402Version: 2,
    resource: { url: supplier.url, description: "", mimeType: "application/json" },
    accepts: [
      {
        scheme: "exact",
        network: "hedera:testnet",
        asset: "0.0.429274",
        amount: "3000",
        payTo: supplier.payTo,
        maxTimeoutSeconds: 60,
        extra: { feePayer: "0.0.7162784" },
      },
    ],
  };
  const setup = (result: string | null) => {
    const lines: Array<Record<string, unknown>> = [];
    const released: unknown[] = [];
    const logs: string[] = [];
    // valid-start long ago, so the on-chain check runs at once
    const txId = "0.0.1001@1000000000.000000001";
    const buyer = new Buyer({
      elf: "tinsel.elves.naughtyornice.eth",
      usdcTokenId: "0.0.429274",
      policy: {} as never,
      ledger: { release: (i: unknown) => released.push(i) } as never,
      signer: (onReserved) => ({
        accountId: "0.0.1001",
        createPartiallySignedTransferTransaction: async () => {
          onReserved(
            {
              network: "hedera:testnet",
              token: "0.0.429274",
              amount: 3000n,
              payTo: supplier.payTo,
              epoch: 4,
            },
            txId,
          );
          return Buffer.from("signed").toString("base64");
        },
      }),
      txResult: async () => result,
      writer: { write: async (l: Record<string, unknown>) => lines.push(l) } as never,
      epoch: () => 4,
      log: (e) => logs.push(e),
      fetchImpl: async (_u, init) =>
        new Headers(init?.headers).has("payment-signature")
          ? new Response("upstream timeout", { status: 502 })
          : new Response("{}", {
              status: 402,
              headers: {
                "payment-required": Buffer.from(JSON.stringify(requirements)).toString("base64"),
              },
            }),
    });
    return { buyer, lines, released, logs, txId };
  };
  const settle = async (b: Buyer) => {
    for (let i = 0; i < 50 && b.unresolved.size > 0; i++)
      await new Promise((r) => setTimeout(r, 10));
  };

  it("writes the COST line when the transfer went through anyway", async () => {
    const t = setup("SUCCESS");
    await expect(
      t.buyer.buy(supplier, {}, { parse: (x: unknown) => x } as never, {
        category: "input",
        service: "token-brief",
      }),
    ).rejects.toThrow();
    await settle(t.buyer);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.lines).toHaveLength(1);
    expect(t.lines[0]).toMatchObject({
      type: "COST",
      hederaTxId: t.txId,
      amount: "0.003000",
      counterparty: supplier.payTo,
      epoch: 4,
    });
    expect(t.released).toHaveLength(0);
  });

  it("releases the reservation when the transfer never landed", async () => {
    const t = setup(null);
    await expect(
      t.buyer.buy(supplier, {}, { parse: (x: unknown) => x } as never, {
        category: "input",
        service: "token-brief",
      }),
    ).rejects.toThrow();
    await settle(t.buyer);
    expect(t.lines).toHaveLength(0);
    expect(t.released).toHaveLength(1);
    expect(t.logs).toContain("buy.not_settled");
  });

  it("a job past its deadline skips optional inputs without calling the supplier", async () => {
    let called = false;
    const job = new Job({
      service: "token-brief",
      mode: "normal",
      buyer: {
        isSuspended: () => false,
        buy: async () => {
          called = true;
        },
      } as never,
      mirror: {} as never,
      model: null,
      inferenceSupplier: null,
      supplierFor: () => null,
      now: () => new Date(10_000),
      fetchImpl: fetch,
      deadline: 12_000,
    });
    expect(await job.buy(supplier, {}, {} as never, { optional: true })).toBeNull();
    expect(job.decisions).toEqual([
      { supplier: "vouch-price", action: "skipped", reason: "deadline" },
    ]);
    await expect(job.buy(supplier, {}, {} as never, { optional: false })).rejects.toBeInstanceOf(
      RequiredInputUnavailable,
    );
    expect(called).toBe(false);
  });
});

describe("supplier suspension", () => {
  it("suspends after two failures and retries once after the cooldown", () => {
    const b = new Buyer({ log: () => {} } as never);
    const fail = (b as unknown as { fail: (id: string, r: string) => void }).fail.bind(b);
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      fail("s", "x");
      expect(b.isSuspended("s")).toBe(false);
      fail("s", "x");
      expect(b.isSuspended("s")).toBe(true);
      now += Buyer.SUSPENSION_MS;
      expect(b.isSuspended("s")).toBe(false);
      fail("s", "x");
      expect(b.isSuspended("s")).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });
});
