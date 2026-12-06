import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { toAtomic } from "@non/shared";
import { z } from "zod";
import { callElf, hederaSigner } from "../index.js";

/**
 * Demo shoppers: three buyer agents of ours ("the reindeer") that keep the fleet busy with real
 * x402 purchases, so the site and the demo show live traffic. They are OURS: they pay from the
 * builder buyer account, which fleet/judge.json excludes, so they never count as outside revenue
 * and cannot make an elf NICE. Each round, each shopper picks the job it needs, finds the elf that
 * sells it from the fleet's cards, and pays only if the price is within its limit.
 *   pnpm -F @non/client shoppers          (stops at SHOPPER_MAX_SPEND_USDC)
 */
const Env = z.object({
  FLEET_PUBLIC_URL: z.url(),
  BUYER_ACCOUNT_ID: z.string().regex(/^0\.0\.\d+$/),
  BUYER_PRIVATE_KEY: z.string().min(1),
  BUYER_KEY_TYPE: z.enum(["ecdsa", "ed25519"]).default("ecdsa"),
  HEDERA_NETWORK: z.literal("hedera:testnet").default("hedera:testnet"),
  SHOPPER_INTERVAL_S: z.coerce.number().int().min(20).default(150),
  SHOPPER_MAX_SPEND_USDC: z.string().default("1.5"),
  SHOPPER_LOG: z.string().default("var/shoppers.jsonl"),
});
const env = Env.parse(process.env);

interface Need {
  service: string;
  query: string;
  why: string;
}
/** What each shopper wants; one need is picked per round. */
const SHOPPERS: Array<{ name: string; role: string; needs: Need[] }> = [
  {
    name: "comet",
    role: "trading bot",
    needs: [
      { service: "news-to-signal", query: "topic=HBAR", why: "lean on HBAR before rebalancing" },
      { service: "news-to-signal", query: "topic=BTC", why: "lean on BTC before rebalancing" },
      { service: "token-brief", query: "token=HBAR", why: "fresh HBAR brief" },
      {
        service: "contract-explainer",
        query: "address=0x8004A818BFB912233c491871b3d84c89A494BD9e",
        why: "read the agent registry before listing itself",
      },
    ],
  },
  {
    name: "vixen",
    role: "risk desk",
    needs: [
      {
        service: "counterparty-check",
        query: "target=https://usevouch.fly.dev/v1/price",
        why: "vet a paid API before using it",
      },
      {
        service: "contract-explainer",
        query: "address=0x8004B663056A597Dffe9eCcC1965A193B7388713",
        why: "explain a contract before approving it",
      },
    ],
  },
  {
    name: "dasher",
    role: "treasury agent",
    needs: [
      { service: "token-brief", query: "token=0.0.429274", why: "check the USDC it holds" },
      {
        service: "contract-explainer",
        query: "address=0xAC7CDc545c5622e07FcBbe743CeDB81279286Fc3",
        why: "explain the epoch contract it is paid around",
      },
    ],
  },
];

const Card = z.object({ name: z.string(), service: z.string(), priceUsdc: z.string() });
const Health = z.object({
  elves: z.array(z.object({ label: z.string(), up: z.boolean(), url: z.string() })),
});
const signer = hederaSigner(env.BUYER_ACCOUNT_ID, env.BUYER_PRIVATE_KEY, {
  keyType: env.BUYER_KEY_TYPE,
  network: env.HEDERA_NETWORK,
});
const cap = toAtomic(env.SHOPPER_MAX_SPEND_USDC, 6);
mkdirSync(dirname(env.SHOPPER_LOG), { recursive: true });
const log = (event: Record<string, unknown>) => {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event });
  console.log(line);
  appendFileSync(env.SHOPPER_LOG, `${line}\n`);
};

/** Elves on duty, by service: the cheapest live one wins. */
async function market(): Promise<Map<string, { name: string; url: string; price: bigint }>> {
  const health = Health.parse(await (await fetch(`${env.FLEET_PUBLIC_URL}/healthz`)).json());
  const out = new Map<string, { name: string; url: string; price: bigint }>();
  for (const e of health.elves.filter((x) => x.up)) {
    try {
      const card = Card.parse(await (await fetch(e.url)).json());
      const price = toAtomic(card.priceUsdc, 6);
      const best = out.get(card.service);
      if (!best || price < best.price)
        out.set(card.service, { name: card.name, url: `${e.url}/${card.service}`, price });
    } catch {
      // an elf whose card does not load is skipped this round
    }
  }
  return out;
}

let spent = 0n;
let round = 0;
log({ event: "start", shoppers: SHOPPERS.map((s) => s.name), capUsdc: env.SHOPPER_MAX_SPEND_USDC });
for (;;) {
  round += 1;
  const shelf = await market().catch(() => new Map());
  for (const s of SHOPPERS) {
    const need = s.needs[(round + s.name.length) % s.needs.length] as Need;
    const offer = shelf.get(need.service);
    if (!offer) {
      log({ event: "skip", shopper: s.name, service: need.service, reason: "no elf on duty" });
      continue;
    }
    // pay up to twice the card price: elves may raise prices when inputs get dearer
    const limit = offer.price * 2n;
    if (spent + limit > cap) {
      log({ event: "stop", reason: "spend cap", spentUsdc: Number(spent) / 1e6 });
      process.exit(0);
    }
    const t0 = Date.now();
    try {
      const r = await callElf({
        url: `${offer.url}?${need.query}`,
        signer,
        maxAmount: limit,
        network: env.HEDERA_NETWORK,
      });
      const settled = r.status === 200 && r.hederaTxId !== null;
      // the exact amount is in the ledger line; count the limit so the cap is never crossed
      if (settled) spent += limit;
      log({
        event: "buy",
        shopper: s.name,
        role: s.role,
        why: need.why,
        elf: offer.name,
        status: r.status,
        cardPriceUsdc: Number(offer.price) / 1e6,
        hederaTxId: r.hederaTxId,
        receiptMatches: r.receiptMatches,
        ms: Date.now() - t0,
      });
    } catch (err) {
      log({ event: "error", shopper: s.name, elf: offer.name, error: String(err).slice(0, 200) });
    }
  }
  const jitter = Math.floor(Math.random() * 30_000);
  await new Promise((r) => setTimeout(r, env.SHOPPER_INTERVAL_S * 1000 + jitter));
}
