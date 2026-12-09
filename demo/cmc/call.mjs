// The CMC film's terminal scene: hire Tinsel for a token brief on a Hedera token id, over x402 on
// Hedera testnet, and print what came back. Recorded with demo/cap.mjs into studio/casts/cmc-call.json.
//   node --env-file=.env demo/cmc/call.mjs <fleet-url> <token>
import { join } from "node:path";
const root = new URL("../..", import.meta.url).pathname;
const { callElf, hederaSigner } = await import(join(root, "packages/client/dist/index.js"));
const [base, token] = process.argv.slice(2);
const url = `${base}/elves/tinsel/token-brief?token=${token}`;
const network = "hedera:testnet";
const signer = hederaSigner(process.env.BUYER_ACCOUNT_ID, process.env.BUYER_PRIVATE_KEY, { keyType: process.env.BUYER_KEY_TYPE ?? "ecdsa", network });
console.log(`→ GET /elves/tinsel/token-brief?token=${token}`);
console.log("← 402 Payment Required · paying in USDC on hedera:testnet …");
const r = await callElf({ url, signer, maxAmount: 100_000n, network });
console.log(`← ${r.status} · paid in ${r.hederaTxId}`);
console.log(`receipt signed by the elf, matches response: ${r.receiptMatches}\n`);
const b = r.data.brief;
const m = b.market;
console.log(JSON.stringify({
  token: b.token,
  price: b.price,
  market: m && {
    source: m.source, cmcId: m.cmcId, name: m.name, rank: m.rank,
    marketCapUsd: m.marketCapUsd, volume24hUsd: m.volume24hUsd,
    change24hPct: m.change24hPct, change7dPct: m.change7dPct,
    category: m.category, contracts: m.contracts.slice(0, 2), flags: m.flags,
  },
  summary: b.summary,
}, null, 2));
