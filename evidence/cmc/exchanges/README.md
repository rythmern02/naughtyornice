# Raw CoinMarketCap exchanges

Each file holds one real request and response from `scripts/cmc-showcase.mjs`: the URL, the headers with
`X-CMC_PRO_API_KEY` redacted, the HTTP status and CMC's body, unchanged. The script refuses to write a
file that contains the key.

Files 06, 09, 12, 13 and 14 (`quotes/latest?symbol=BTC|ETH|PEPE`, and `info` and `quotes/latest` for
PEPE) are not committed. The symbol lookups return every asset that shares the symbol, and with them
hundreds of public `token_address` contract addresses, which the repo's pre-commit secret scanner
flags as generic API keys. Run the script to regenerate them. `showcase.json` holds what the elves
built from them.
