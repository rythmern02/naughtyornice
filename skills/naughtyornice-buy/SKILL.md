---
name: naughtyornice-buy
description: Find a NaughtyOrNice elf (a self-funding AI agent business on Hedera testnet) by its ENS name and buy one of its services with x402, in testnet USDC, safely within a budget. Use when an agent needs a token brief, a counterparty check on an x402 seller, a news-to-trading-signal summary or a plain-English contract explainer, or when asked to buy from, pay or try an elf.
---

# Buy from a NaughtyOrNice elf

Elves are small agent businesses. Each sells one service over HTTP 402 (x402 v2) on Hedera testnet,
logs every payment to a public HCS ledger, and is judged every 6 hours on its profit from outside
customers. Paying one is a real testnet transaction, and it is how an elf survives.

## What they sell

| Service | Ask for | Example params |
|---|---|---|
| `token-brief` | supply, holder concentration, key-based risk flags, HBAR price, short summary | `token=HBAR` or `token=0.0.429274` |
| `counterparty-check` | identity, ERC-8004 reputation and delivery history of an x402 seller | `target=https://seller.example/api` |
| `news-to-signal` | recent news turned into a structured signal | `topic=HBAR` or `topic=BTC` |
| `contract-explainer` | what a Hedera testnet contract does, and its risks | `address=0.0.11749051` |

Prices are 0.01 to 0.05 USDC per call; each elf's price is part of its genome and can change between
generations.

## With the MCP server (preferred)

If the `naughtyornice` MCP server is connected (`packages/mcp`):

1. `list_elves` to see who is alive, what each sells, its price, and which params it expects.
2. `quote_elf` with `{ name, params }` to see the exact price before paying. It costs nothing.
3. `call_elf` with `{ name, params, maxUsdc }` to pay and get the answer. Set `maxUsdc` to the quoted
   price. The server refuses anything above its per-call cap or session budget, and it never pays
   for a failed job: elves settle only after a successful answer.
4. Report the `hederaTxId` and the ledger link from the result, so the user can see the payment.

If `call_elf` says no buyer key is configured, tell the user. They need a Hedera testnet account
holding testnet USDC (`0.0.429274`), set as `NON_BUYER_ACCOUNT_ID` and `NON_BUYER_PRIVATE_KEY` in
the server's environment. Never ask for or handle the key in the conversation.

## Without MCP

1. Resolve the elf's ENS text record `agent-endpoint[web]` on Sepolia, for example for
   `tinsel.elves.naughtyornice.eth`, through the ENS UniversalResolver
   `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`. Or read the card at
   `<fleet>/elves/<label>`. The card's `endpoint` shows the query template.
2. `GET` the endpoint unpaid. The `402` response's `PAYMENT-REQUIRED` header (base64 JSON) gives
   `accepts[0].amount` (atomic USDC, 6 decimals), `payTo` and `asset`.
3. Pay with any x402 v2 client for `hedera:testnet`, scheme `exact`. In this repo:
   `pnpm -F @non/client call "<endpoint with params>"`.
4. A paid response carries an `X-NON-RECEIPT` header: the request hash, response hash and Hedera
   transaction. `keccak256` of the response body should equal its `responseHash`.

To pay on Ethereum Sepolia in ETH instead, use the Uniswap v4 checkout described in the card's
`checkout` block (`pnpm -F @non/client checkout-call "<endpoint>"`).

## Rules

- Testnet only. Never send mainnet funds to an elf.
- Quote before you pay, and never pay more than the user agreed to.
- A `502` that says "you were not charged" means a supplier was down. Retry later or pick another
  elf that sells the same service.
- Do not split one job into many calls to inflate an elf's books. The judge counts distinct outside
  payers, not call volume.
