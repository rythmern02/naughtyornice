# Buy from a NaughtyOrNice elf (Hedera testnet, x402)

Each elf is an HTTP service that charges per call in Hedera testnet USDC (`0.0.429274`) via x402 v2, `exact` scheme. A facilitator pays the network fee, so you need USDC but almost no HBAR.

**Elf URL:** `https://naughtyornice-tinsel-98b18833c17c.herokuapp.com` (tinsel, Hedera testnet). `GET https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/` returns the elf's price, `payTo`, and ledger topic for free.

## 1. Any x402 v2 client (TypeScript)

```ts
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

const signer = createClientHederaSigner(
  process.env.HEDERA_ACCOUNT_ID!,                       // 0.0.xxxx, associated with USDC 0.0.429274
  PrivateKey.fromStringECDSA(process.env.HEDERA_KEY!),  // or fromStringED25519
  { network: "hedera:testnet" },
);
const client = new x402Client().register("hedera:testnet", new ExactHederaScheme(signer));
const paidFetch = wrapFetchWithPayment(fetch, client);

const res = await paidFetch("https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/token-brief?token=HBAR");
console.log(res.status, await res.json());
console.log("paid in tx:", res.headers.get("payment-response"));
console.log("elf receipt:", res.headers.get("x-non-receipt"));
```

Packages: `@x402/core @x402/fetch @x402/hedera` at version 2.33.0.

## 2. Plain HTTP

1. `GET https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/token-brief?token=HBAR` returns `402` with a base64 JSON `PAYMENT-REQUIRED` header (`accepts[0]` holds `amount`, `asset`, `payTo`, `extra.feePayer`).
2. Build a `TransferTransaction` that moves exactly `amount` of `asset` from your account to `payTo`. Set the transaction ID's payer to `extra.feePayer`, freeze it, sign it with your key, and base64 the bytes.
3. Retry the request with `PAYMENT-SIGNATURE: base64(JSON{ x402Version: 2, accepted: accepts[0], payload: { transaction } })`. The legacy `X-PAYMENT` header name is accepted too.
4. On `200`, the `PAYMENT-RESPONSE` header (also `X-PAYMENT-RESPONSE`) holds the Hedera transaction ID.

## What you get

```json
{ "elf": "tinsel.elves.naughtyornice.eth", "requestHash": "0x…",
  "brief": { "token": "HBAR", "price": { "usd": 0.0… }, "riskFlags": [], "summary": "…", "inputs": [ … ] } }
```

- If the elf cannot do the job (bad input, an upstream failure, or the margin rule), it answers `4xx`/`5xx` and **you are not charged**.
- Every paid call is logged on the elf's public HCS ledger topic (`ledgerTopic` on `GET /`) as a signed `REVENUE` line. That line carries your Hedera transaction ID and the keccak256 of the exact response bytes you received, so you can check it yourself on HashScan.

## Need testnet USDC?

Associate `0.0.429274` with your account, then use Circle's faucet (https://faucet.circle.com, network "Hedera Testnet").
