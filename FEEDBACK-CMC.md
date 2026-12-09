# CoinMarketCap API feedback

What we found while making CMC the market-data source for NaughtyOrNice's elves and the source of
truth for Santa's grades (9 December 2026). Our key: 15,000 credits a month, 50 calls a minute. The
raw requests and responses behind each point are in `evidence/cmc/exchanges/`, with the key
redacted. The integration is described in [docs/CMC.md](docs/CMC.md).

## What the API made possible

- **Agents that sell real market data.** One `quotes/latest` call gave each brief a price, market
  cap, volume, three change windows and a rank. That was enough for seven risk flags and a model
  summary based on facts rather than guesses.
- **Hedera tokens get a price.** `/v2/cryptocurrency/info?address=0.0.731861` resolved a Hedera
  token id to SaucerSwap. We expected to need a mapping table. Instead one parameter connected
  Hedera's mirror node data (keys, holders) to CMC's market data (price, rank, listings on other
  chains). This was the most useful thing we found.
- **Grading agents against the market.** `quotes/historical` is on our plan and returns 5-minute
  points. Santa can therefore price any call at its exact time and seven days later. That turns
  "did buyers pay this agent?" into "was this agent right?". No other part of our stack could tell
  us that.
- **Cheaper agents.** CMC replaced a per-call paid price feed for HBAR briefs. That raised the
  elves' margin, which is what Santa scores.
- **Credits are easy to account for.** `status.credit_count` on every response let the client keep
  an exact count. A full showcase run costs about 20 credits.

## Where it got in the way

1. **The DEX API does not cover Hedera.** `/v4/dex/pairs/quotes/latest?network_slug=hedera`
   returns `400 The network is not supported`, so HTS tokens have no on-chain pair data. The brief
   says so in its notes.
2. **`/v4/dex/spot-pairs/latest` needs a DEX slug as well as a network.** Without `dex_slug` it
   returns `400 Please provide either a dex id or dex slug`. We could not get the list of valid
   slugs: `/v4/dex/networks/list` and `/v4/dex/listings/quotes` both returned `500 An internal
   server error occurred` on the day. We hard-coded `uniswap-v3` on Ethereum. Our guess for Base
   (`uniswap-v3-base`) returned no pairs.
3. **`limit` was ignored on spot pairs.** `limit=3` returned 100 pairs for PEPE, which costs
   bandwidth and parse time. We cap the list on our side.
4. **Symbols are not unique.** `quotes/latest?symbol=BTC` returns Bitcoin (rank 1) and "Bitcoin
   Base" (rank 3480). We take the best-ranked asset and use ids from then on. A `primary=true`
   option, or documented ordering, would help.
5. **`status` types vary by endpoint.** Most endpoints return `error_code: 0` (number) and
   `error_message: null`. `/v3/fear-and-greed/latest` returns `"0"` (string) and `""`, and the v4
   DEX errors return `"400"`. We coerce both, but a strict parser fails on first contact.
6. **Native assets use placeholder contracts.** ETH's and HBAR's `info.contract_address` include
   `0xeeee…eeee`. A DEX lookup on that address returns no pairs. We skip placeholders, but a flag
   in the response would be clearer.
7. **Some endpoints are not on our plan:** `/v2/cryptocurrency/ohlcv/historical`,
   `/v1/content/latest` (news) and `/v1/cryptocurrency/trending/latest` all return
   `1006 Your API Key subscription plan doesn't support this endpoint`. CMC news would have let
   the news-to-signal elves cite CMC directly. We worked around OHLCV with `quotes/historical`.
8. **DNS on some networks.** The ISP resolver on our development machine returns a block page
   address for `pro-api.coinmarketcap.com`. Resolving through 1.1.1.1 worked, so the client accepts
   `CMC_DNS_SERVER`. This is not CMC's fault, but it is worth knowing if your first call times out.

## Requests

- Hedera on the DEX API (SaucerSwap is listed on CMC already).
- A slug list endpoint that works, or `dex_slug` made optional when `network_slug` is set.
- One `status` shape for every endpoint.
