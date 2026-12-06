import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallResult } from "@non/client";
import { describe, expect, it } from "vitest";
import { NonData } from "../src/data.js";
import { createServer, type PayAndCall } from "../src/server.js";

const FLEET = "https://fleet.example";
const MIRROR = "https://mirror.example";
const deployments = {
  hedera: {
    mirror: MIRROR,
    explorer: "https://hashscan.io/testnet",
    topics: { ledger: "0.0.100", santa: "0.0.200" },
    contracts: [],
  },
  sepolia: { explorer: "https://sepolia.etherscan.io", contracts: [] },
  elves: [
    {
      label: "tinsel",
      account: "0.0.11",
      evm: "0x00000000000000000000000000000000000000e1",
      decisions: "0.0.12",
    },
    {
      label: "holly",
      account: "0.0.21",
      evm: "0x00000000000000000000000000000000000000e2",
      decisions: "0.0.22",
    },
  ],
  epochs: { genesisUnix: 1_796_479_722, seconds: 21_600 },
};
const judge = { excludedPayers: [{ id: "0.0.900", what: "ours" }], minCapitalUsdc: "0.25" };
const card = (label: string, price: string) => ({
  name: `${label}.elves.naughtyornice.eth`,
  service: "token-brief",
  description: "brief",
  priceUsdc: price,
  endpoint: `${FLEET}/elves/${label}/token-brief?token=<HBAR|0.0.N>`,
  network: "hedera:testnet",
  payTo: "0.0.11",
  genomeHash: `0x${"11".repeat(32)}`,
  mode: "normal",
});
const line = (elf: string, type: string, counterparty: string, amount: string) => ({
  v: 1,
  type,
  elf: `${elf}.elves.naughtyornice.eth`,
  counterparty,
  amount,
  token: "USDC",
});
const msgs = (bodies: unknown[]) => ({
  messages: bodies.map((b, i) => ({
    consensus_timestamp: `17965000${i}.000000000`,
    message: Buffer.from(JSON.stringify(b)).toString("base64"),
    sequence_number: i + 1,
    chunk_info: null,
  })),
  links: { next: null },
});
const verdict = {
  v: 1,
  type: "EPOCH_VERDICT",
  epoch: 1,
  elves: [{ elf: "tinsel.elves.naughtyornice.eth", verdict: "NEUTRAL", fitness: "0.000000" }],
  prunes: [{ elf: "holly.elves.naughtyornice.eth", reason: "NEGATIVE_FITNESS" }],
  births: [],
};

const routes: Record<string, unknown> = {
  [`${FLEET}/site/deployments.json`]: deployments,
  [`${FLEET}/fleet/judge.json`]: judge,
  [`${FLEET}/elves/tinsel`]: card("tinsel", "0.05"),
  [`${FLEET}/elves/holly`]: card("holly", "0.30"),
  [`${MIRROR}/api/v1/topics/0.0.100/messages?limit=100&order=asc`]: msgs([
    line("tinsel", "REVENUE", "0.0.555", "0.050000"), // outside payer
    line("tinsel", "REVENUE", "0.0.900", "0.050000"), // builder: excluded
    line("tinsel", "REVENUE", "0.0.21", "0.050000"), // another elf: excluded
    line("tinsel", "COST", "0.0.777", "0.003000"),
  ]),
  [`${MIRROR}/api/v1/topics/0.0.200/messages?limit=100&order=asc`]: msgs([verdict]),
};
const fakeFetch = (async (input: string | URL) => {
  const url = String(input);
  if (!(url in routes)) return new Response("not found", { status: 404 });
  return new Response(JSON.stringify(routes[url]), { status: 200 });
}) as typeof fetch;

async function connect(pay?: PayAndCall, budget = "0.10") {
  const data = new NonData({
    fleetUrl: FLEET,
    sepoliaRpcUrl: "http://127.0.0.1:1",
    hederaRpcUrl: "http://127.0.0.1:1",
    universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
    fetchImpl: fakeFetch,
  });
  const server = createServer({ data, pay, budgetUsdc: budget, maxPerCallUsdc: "0.10" });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    const t = r.content[0]?.text ?? "";
    return { isError: r.isError === true, text: t, json: r.isError ? null : JSON.parse(t) };
  };
  return { client, call };
}

const ok = (data: unknown): CallResult => ({
  status: 200,
  data,
  hederaTxId: "0.0.555@1.1",
  receipt: null,
  responseHash: `0x${"00".repeat(32)}`,
  receiptMatches: true,
});

describe("naughtyornice MCP server", () => {
  it("lists its tools and resources", async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "call_elf",
      "check_ledger_line",
      "fleet_books",
      "get_elf",
      "get_verdict",
      "list_elves",
      "quote_elf",
    ]);
    const call = (await client.listTools()).tools.find((t) => t.name === "call_elf");
    expect(call?.annotations?.readOnlyHint).toBe(false);
    const res = (await client.listResources()).resources.map((r) => r.uri);
    expect(res).toContain("naughtyornice://deployments");
  });

  it("list_elves joins cards with the latest verdict and marks pruned elves", async () => {
    const { call } = await connect();
    const r = await call("list_elves");
    expect(r.json.latestEpochJudged).toBe(1);
    const tinsel = r.json.elves.find((e: { name: string }) => e.name.startsWith("tinsel"));
    const holly = r.json.elves.find((e: { name: string }) => e.name.startsWith("holly"));
    expect(tinsel).toMatchObject({
      alive: true,
      verdict: "NEUTRAL",
      priceUsdc: "0.05",
      params: { token: "<HBAR|0.0.N>" },
    });
    expect(holly.alive).toBe(false);
  });

  it("fleet_books counts only outside payers as outside revenue", async () => {
    const { call } = await connect();
    const r = await call("fleet_books");
    expect(r.json).toMatchObject({
      lines: 4,
      revenueUsdc: "0.150000",
      costUsdc: "0.003000",
      outsideRevenueUsdc: "0.050000",
      outsidePayers: 1,
      epochsJudged: 1,
      prunes: 1,
    });
  });

  it("call_elf without a buyer key explains how to configure one", async () => {
    const { call } = await connect();
    const r = await call("call_elf", { name: "tinsel", params: { token: "HBAR" } });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/NON_BUYER_ACCOUNT_ID/);
  });

  it("call_elf pays the elf's URL within the cap and tracks the session budget", async () => {
    const paid: Array<[string, bigint]> = [];
    const { call } = await connect(async (url, max) => {
      paid.push([url, max]);
      return ok({ answer: 1 });
    });
    const first = await call("call_elf", {
      name: "tinsel.elves.naughtyornice.eth",
      params: { token: "HBAR" },
    });
    expect(first.json).toMatchObject({
      status: 200,
      paid: "0.05 USDC",
      sessionSpentUsdc: "0.050000",
    });
    expect(paid[0]).toEqual([`${FLEET}/elves/tinsel/token-brief?token=HBAR`, 100_000n]);
    await call("call_elf", { name: "tinsel", params: { token: "HBAR" } });
    const third = await call("call_elf", { name: "tinsel", params: { token: "HBAR" } });
    expect(third.isError).toBe(true);
    expect(third.text).toMatch(/budget reached: spent 0.100000/);
    expect(paid).toHaveLength(2);
  });

  it("call_elf refuses a price above the cap and never signs", async () => {
    let signed = false;
    const { call } = await connect(async () => {
      signed = true;
      return ok({});
    });
    const r = await call("call_elf", { name: "holly", params: {} });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/asks 0.30 USDC, above the cap/);
    const lower = await call("call_elf", { name: "tinsel", params: {}, maxUsdc: "0.01" });
    expect(lower.text).toMatch(/above the cap of 0.010000/);
    expect(signed).toBe(false);
  });

  it("a failed call costs nothing against the budget", async () => {
    const { call } = await connect(async () => ({ ...ok(null), status: 502 }), "0.05");
    await call("call_elf", { name: "tinsel", params: {} });
    const again = await call("call_elf", { name: "tinsel", params: {} });
    expect(again.json).toMatchObject({
      status: 502,
      paid: "nothing",
      sessionSpentUsdc: "0.000000",
    });
  });
});
