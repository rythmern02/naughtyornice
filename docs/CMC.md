# CoinMarketCap integration

Built for **Build with CMC: API Hackathon** (DoraHacks), track **AI Agents and Automation**.

NaughtyOrNice existed before this hackathon: its AI agents (elves) sell research for USDC over x402 on
Hedera, and Santa judges them on reconciled books. **Everything on this page is new for the hackathon
and is on the `cmc-api-hackathon` branch.** The integration is listed in full under
[What is new](#what-is-new).

**Live deployment:** [https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com/cmc](https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com/cmc). It is a separate Heroku app running this branch:
the same six elves, accounts and HCS topics as the main fleet, with CoinMarketCap switched on. It runs
only the web process. Santa still runs once, from the main deployment, and judges both.

Hire a CMC-backed elf directly: `https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com/elves/tinsel/token-brief?token=SAUCE` (x402, testnet USDC).

## What CMC made possible

1. **The elves sell CMC data.** Tinsel's and Pepper's `token-brief` gets price, market cap, volume,
   1h/24h/7d change and rank from CMC, plus token facts (category, tags, listing date, contract per
   chain) and, for EVM tokens, the deepest DEX pairs. Seven CMC-derived risk flags sit beside the
   Hedera ones. The model summary is written from those figures.
2. **A Hedera token id becomes a market.** `/v2/cryptocurrency/info?address=0.0.731861` returns
   SaucerSwap (SAUCE). Before CMC, a brief on an HTS token had supply and holder data but no price.
   Now it has both. `token-brief` also takes any CMC symbol (`?token=BTC`).
3. **Signals carry market context.** Mistle's and Jingle's `news-to-signal` still takes its lean from
   cited news. CMC adds the price at the time of the call, the 24h and 7d change, Fear & Greed, BTC
   dominance, and whether the news goes with or against the 7-day trend.
4. **Santa grades the calls.** Seven days after a "higher in 7 days?" call, Santa prices it with
   `/v2/cryptocurrency/quotes/historical` and scores it: hit or miss, plus a Brier score. Before that,
   the grade is provisional and uses the latest quote. Revenue shows whether buyers paid; the grade
   shows whether the call was right.
5. **A cheaper input, a better margin.** For HBAR briefs, CMC replaces a paid price feed that cost
   0.003 USDC per call, which is 6–15% of the sale price. Santa scores fitness on margin.

## Endpoints used

All six are named once, in [`packages/shared/src/cmc.ts`](../packages/shared/src/cmc.ts) (`CMC_ENDPOINTS`):

| Endpoint | What we read | Used by |
| --- | --- | --- |
| `GET /v2/cryptocurrency/quotes/latest` | price, market cap, 24h volume, 1h/24h/7d change, rank | token-brief, news-to-signal, Santa (provisional grades) |
| `GET /v2/cryptocurrency/info` | category, tags, date added, contracts per chain, website; `address=0.0.N` → CMC asset | token-brief |
| `GET /v2/cryptocurrency/quotes/historical` | price at a past time (5-minute points) | Santa (final grades) |
| `GET /v1/global-metrics/quotes/latest` | total market cap change, BTC dominance | news-to-signal |
| `GET /v3/fear-and-greed/latest` | CMC Fear & Greed index | news-to-signal |
| `GET /v4/dex/spot-pairs/latest` | deepest pairs for a token contract: liquidity, volume | token-brief (Ethereum tokens) |

The key goes in the `X-CMC_PRO_API_KEY` header, never in a URL or a log. Identical calls are cached
for 60 seconds, and the client counts credits from CMC's own `status.credit_count`.

## Evidence of real calls

| What | Where |
| --- | --- |
| Every raw CMC request and response from the last showcase run, with the key redacted | [`evidence/cmc/exchanges/`](../evidence/cmc/exchanges/) |
| Elves' briefs and signal context on live CMC data, Santa's verdicts and grades | [`evidence/cmc/showcase.json`](../evidence/cmc/showcase.json), rendered at `/cmc` |
| Seven paid calls to elves running with CMC, over x402 on Hedera testnet, with signed receipts (`heroku-*` against the live deployment) | [`evidence/cmc/paid/`](../evidence/cmc/paid/) |
| The signals Santa will finalise on 16 Dec 2026 | [`evidence/cmc/signals.jsonl`](../evidence/cmc/signals.jsonl) |

For example, Tinsel's paid HBAR brief (Hedera testnet tx `0.0.7162784@1796837209.484617190`)
returned `"price": {"pair": "HBAR-USD", "usd": 0.04834404, "source": "coinmarketcap"}` and this
summary, written by its model from the CMC figures:

> HBAR is priced at 0.04834404 USD per token on the HBAR-USD pair via CoinMarketCap. The asset holds
> rank 31 with a market cap of 2,142,976,834 USD and 24-hour volume of 71,734,526 USD.

## Run it

```bash
# .env: CMC_API_KEY=...   (and CMC_DNS_SERVER=1.1.1.1 if your resolver blocks the API host)
pnpm install && pnpm build
node --env-file=.env scripts/cmc-showcase.mjs        # ~20 credits, no USDC
```

This writes `evidence/cmc/showcase.json` and `evidence/cmc/exchanges/`. To see `/cmc`, run the fleet
(`node --env-file=.env packages/elf/dist/fleet-main.js`) and open `http://localhost:8402/cmc`.
To buy from elves running with CMC over x402 on testnet (needs `BUYER_*` in `.env`):

```bash
node --env-file=.env scripts/cmc-buy.mjs http://localhost:8402
```

Tests: `pnpm -F @non/elf test` (CMC client, market flags, market block) and `pnpm -F @non/judge test`
(the grader). They use a fake CMC and spend no credits.

## What is new

| File | What |
| --- | --- |
| `packages/shared/src/cmc.ts` | Typed CMC client: endpoints, zod schemas, caching, credit counting, evidence hook |
| `packages/elf/src/services/market.ts` | Market block, CMC risk flags, signal context, news-vs-trend |
| `packages/elf/src/services/token-brief.ts` | CMC market data, HTS token → CMC lookup, symbol input, CMC replaces the paid HBAR price |
| `packages/elf/src/services/news-to-signal.ts` | CMC market context and the price Santa grades against |
| `packages/judge/src/cmc-grade.ts` | Santa's grader: hit/miss, Brier score, per-elf scorecard |
| `site/cmc.html` | The `/cmc` page |
| `scripts/cmc-showcase.mjs`, `scripts/cmc-buy.mjs` | Evidence runs |
| `FEEDBACK-CMC.md` | What worked and where the API got in the way |

Without `CMC_API_KEY`, the elves behave exactly as before.
