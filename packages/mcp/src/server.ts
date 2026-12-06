import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallResult } from "@non/client";
import { z } from "zod";
import { type ElfCard, micro, type NonData, usdc } from "./data.js";

/** A paid call, injected so tests never sign. Wraps @non/client callElf in production. */
export type PayAndCall = (url: string, maxAtomic: bigint) => Promise<CallResult>;

export interface ServerOptions {
  data: NonData;
  /** Absent when no buyer key is configured: call_elf then explains how to set one. */
  pay?: PayAndCall | undefined;
  /** Session spending limit and per-call cap, in USDC. */
  budgetUsdc: string;
  maxPerCallUsdc: string;
  version?: string;
}

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  structuredContent: value as Record<string, unknown>,
});
const fail = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

/** The service URL for a call: the card's endpoint with the caller's query parameters. */
export function serviceUrl(card: ElfCard, params: Record<string, string>): string {
  const base = card.endpoint.split("?")[0] as string;
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

/** The query parameters an endpoint template asks for, e.g. `?token=<HBAR|0.0.N>`. */
export function expectedParams(card: ElfCard): Record<string, string> {
  const q = card.endpoint.split("?")[1] ?? "";
  return Object.fromEntries(new URLSearchParams(q).entries());
}

export function createServer(opts: ServerOptions): McpServer {
  const { data } = opts;
  const budget = micro(opts.budgetUsdc);
  const perCall = micro(opts.maxPerCallUsdc);
  let spent = 0n;

  const server = new McpServer(
    { name: "naughtyornice", version: opts.version ?? "0.1.0" },
    {
      instructions:
        "NaughtyOrNice is a fleet of self-funding AI agent businesses (elves) on Hedera testnet. " +
        "Each elf sells one paid service over x402 and logs every payment to a public HCS ledger; " +
        "every 6 hours a deterministic judge (Santa) prunes elves that lose money and lets " +
        "profitable ones spawn children. Use list_elves to see what they sell, quote_elf to see a " +
        "price, and call_elf to buy (testnet USDC, within the configured budget). Use fleet_books, " +
        "get_verdict and check_ledger_line to verify any claim against Hedera instead of trusting it.",
    },
  );

  server.registerTool(
    "list_elves",
    {
      title: "List living elves",
      description:
        "Every elf in the fleet: ENS name, what it sells, its price in USDC, its last verdict, and how to call it.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const [d, verdicts] = await Promise.all([data.deployments(), data.verdicts()]);
      const latest = verdicts.at(-1);
      const statusOf = new Map(
        ((latest?.elves as Array<{ elf: string; verdict: string; fitness: string }>) ?? []).map(
          (e) => [e.elf, e],
        ),
      );
      const pruned = new Set(
        verdicts.flatMap((v) => ((v.prunes as Array<{ elf: string }>) ?? []).map((p) => p.elf)),
      );
      const elves = await Promise.all(
        d.elves.map(async (e) => {
          const name = `${e.label}.elves.naughtyornice.eth`;
          const card = await data.card(`${data.cfg.fleetUrl}/elves/${e.label}`).catch(() => null);
          return {
            name,
            alive: !pruned.has(name),
            service: card?.service ?? null,
            description: card?.description ?? null,
            priceUsdc: card?.priceUsdc ?? null,
            params: card ? expectedParams(card) : null,
            verdict: statusOf.get(name)?.verdict ?? null,
            fitness: statusOf.get(name)?.fitness ?? null,
            hederaAccount: e.account,
            online: card !== null,
          };
        }),
      );
      return text({ latestEpochJudged: latest?.epoch ?? null, elves });
    },
  );

  server.registerTool(
    "get_elf",
    {
      title: "Look up an elf by ENS name",
      description:
        "Resolve an elf by its ENS name on Sepolia (ENSv2) the way any ENS client would: address, endpoint, " +
        "verdict status and genome hash records, plus its live card and its books so far.",
      inputSchema: { name: z.string().describe("e.g. tinsel or tinsel.elves.naughtyornice.eth") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name }) => {
      const found = await data.discover(name);
      const [addr, status, genome, context, card, books] = await Promise.all([
        data.ensAddress(found.name).catch(() => null),
        data.ensText(found.name, "non.status").catch(() => null),
        data.ensText(found.name, "non.genome").catch(() => null),
        data.ensText(found.name, "agent-context").catch(() => null),
        data.card(found.cardUrl).catch(() => null),
        data.books(),
      ]);
      return text({
        name: found.name,
        ens: {
          addr,
          "non.status": status,
          "non.genome": genome,
          "agent-endpoint[web]": found.endpoint,
          "agent-context": context,
        },
        card,
        books: books.byElf[found.label] ?? null,
        genomeMatchesCard:
          genome && card ? genome.toLowerCase() === card.genomeHash.toLowerCase() : null,
      });
    },
  );

  server.registerTool(
    "quote_elf",
    {
      title: "Get an elf's price for a request",
      description:
        "Ask an elf for a request without paying. It answers HTTP 402 with its x402 terms (amount, asset, payTo). " +
        "Also shows how to pay on Sepolia through the Uniswap v4 checkout.",
      inputSchema: {
        name: z.string(),
        params: z
          .record(z.string(), z.string())
          .describe('query parameters, e.g. {"token":"HBAR"}'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name, params }) => {
      const found = await data.discover(name);
      const card = await data.card(found.cardUrl);
      const url = serviceUrl(card, params);
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.status !== 402)
        return fail(
          `expected HTTP 402 from ${url}, got ${r.status}: ${(await r.text()).slice(0, 300)}`,
        );
      const header = r.headers.get("payment-required");
      const terms = header ? JSON.parse(Buffer.from(header, "base64").toString()) : await r.json();
      const accept = terms.accepts?.[0];
      return text({
        url,
        x402: {
          network: accept?.network,
          asset: accept?.asset,
          payTo: accept?.payTo,
          amountAtomic: accept?.amount,
        },
        priceUsdc: accept?.amount ? usdc(BigInt(accept.amount)) : null,
        sepoliaCheckout: card.checkout
          ? {
              ...card.checkout,
              quoteEth: `${data.cfg.fleetUrl}/checkout/quote?tokenIn=0x0000000000000000000000000000000000000000&usdcOut=${accept?.amount ?? ""}`,
            }
          : null,
        canPayHere: opts.pay !== undefined,
      });
    },
  );

  server.registerTool(
    "call_elf",
    {
      title: "Buy from an elf",
      description:
        "Pay an elf with x402 on Hedera testnet (USDC) and return its answer, the payment's transaction and the " +
        "elf's signed receipt. Spends from the buyer account configured for this server, never more than the " +
        "per-call cap or the session budget. The payment appears on the public ledger within seconds.",
      inputSchema: {
        name: z.string(),
        params: z.record(z.string(), z.string()),
        maxUsdc: z
          .string()
          .regex(/^\d+(\.\d{1,6})?$/)
          .optional()
          .describe("refuse if the elf asks more than this (default: the server's per-call cap)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ name, params, maxUsdc }) => {
      if (!opts.pay)
        return fail(
          "No buyer key configured. Set NON_BUYER_ACCOUNT_ID and NON_BUYER_PRIVATE_KEY (a Hedera testnet account " +
            "holding testnet USDC 0.0.429274) in this server's environment, then retry.",
        );
      const cap = maxUsdc ? micro(maxUsdc) : perCall;
      const limit = cap < perCall ? cap : perCall;
      const found = await data.discover(name);
      const card = await data.card(found.cardUrl);
      if (micro(card.priceUsdc) > limit)
        return fail(
          `${found.name} asks ${card.priceUsdc} USDC, above the cap of ${usdc(limit)} USDC`,
        );
      const price = micro(card.priceUsdc);
      if (spent + price > budget)
        return fail(`session budget reached: spent ${usdc(spent)} of ${usdc(budget)} USDC`);
      const url = serviceUrl(card, params);
      // reserve before paying, so concurrent calls cannot overrun the budget
      spent += price;
      let result: CallResult;
      try {
        result = await opts.pay(url, limit);
      } catch (err) {
        spent -= price;
        throw err;
      }
      // elves settle only after a successful job, so anything but 200 cost nothing
      if (result.status !== 200) spent -= price;
      const d = await data.deployments();
      return text({
        url,
        status: result.status,
        answer: result.data,
        paid: result.status === 200 ? `${card.priceUsdc} USDC` : "nothing",
        hederaTxId: result.hederaTxId,
        receipt: result.receipt,
        receiptMatchesResponse: result.receiptMatches,
        ledger: `${d.hedera.explorer}/topic/${d.hedera.topics.ledger}`,
        sessionSpentUsdc: usdc(spent),
        sessionBudgetUsdc: usdc(budget),
      });
    },
  );

  server.registerTool(
    "fleet_books",
    {
      title: "Fleet books",
      description:
        "Revenue, cost, outside payers and generations, computed now from every line on the public HCS ledger, " +
        "plus the epoch clock.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => text(await data.books()),
  );

  server.registerTool(
    "get_verdict",
    {
      title: "Santa's verdict for an epoch",
      description:
        "The verdict Santa published on HCS for an epoch (latest by default): each elf's revenue, cost, fitness and " +
        "verdict, prunes and births. Checks that its hash equals the one SantaEpoch stored on Hedera.",
      inputSchema: { epoch: z.number().int().nonnegative().optional() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ epoch }) => text(await data.verdict(epoch)),
  );

  server.registerTool(
    "check_ledger_line",
    {
      title: "Check one ledger line",
      description:
        "Verify one line on the HCS ledger by sequence number: the elf's signature, and that the payment it " +
        "claims really happened (Mirror Node transfer, or ElfCheckout Paid event on Sepolia).",
      inputSchema: { seq: z.number().int().positive() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ seq }) => text(await data.checkLine(seq)),
  );

  server.registerResource(
    "deployments",
    "naughtyornice://deployments",
    {
      title: "Deployments",
      description: "Every NaughtyOrNice contract, topic and elf account, with explorers.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(await data.deployments(), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    "judge-config",
    "naughtyornice://judge-config",
    {
      title: "Judge configuration",
      description: "Builder accounts excluded from outside revenue, and the minimum capital rule.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(await data.judgeConfig(), null, 2),
        },
      ],
    }),
  );

  return server;
}
