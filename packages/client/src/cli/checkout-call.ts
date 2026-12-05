import { ELF_CHECKOUT_ABI } from "@non/indexer";
import { canonicalHash } from "@non/shared";
import {
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  parseAbi,
  parseEventLogs,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { z } from "zod";

/**
 * Buy one elf call on Sepolia, paying in ETH or USDC through ElfCheckout (PRD § Uniswap spec):
 *   1. GET the service unpaid: the 402 quote gives the price in USDC; the card gives the checkout;
 *   2. ETH: ask the v4 Quoter how much ETH buys that much USDC in the fleet pool (+1% slack);
 *   3. ElfCheckout.pay(label, token, amountIn, minOut = price, ref = request hash);
 *   4. GET again with X-CHECKOUT-TX: the elf checks the Paid event, serves and logs REVENUE.
 *   pnpm -F @non/client checkout-call <service url> [--usdc]
 * Signs with SEPOLIA_BUYER_PRIVATE_KEY (or the Sepolia deployer, a builder account whose
 * payments the judge excludes from outside revenue).
 */
const Env = z.object({
  SEPOLIA_RPC_URL: z.url(),
  SEPOLIA_BUYER_PRIVATE_KEY: z.string().optional(),
  SEPOLIA_DEPLOYER_PRIVATE_KEY: z.string().optional(),
  V4_QUOTER_ADDRESS: z.string().default("0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244"),
});
const env = Env.parse(process.env);
const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith("--"));
if (!target) throw new Error("usage: checkout-call <service url> [--usdc]");
const payUsdc = args.includes("--usdc");
const raw = env.SEPOLIA_BUYER_PRIVATE_KEY ?? env.SEPOLIA_DEPLOYER_PRIVATE_KEY;
if (!raw) throw new Error("set SEPOLIA_BUYER_PRIVATE_KEY");
const account = privateKeyToAccount(`0x${raw.replace(/^0x/, "")}` as Hex);
if (!env.SEPOLIA_BUYER_PRIVATE_KEY)
  console.log(`buyer ${account.address} (builder: excluded payer)`);

const url = new URL(target);
const cardUrl = url.href.slice(0, url.href.lastIndexOf("/"));
const card = (await (await fetch(cardUrl)).json()) as {
  checkout?: { contract: Hex; asset: Hex; label: string };
};
if (!card.checkout) throw new Error(`${cardUrl} takes no Sepolia checkout payments`);
const { contract, asset: usdc, label } = card.checkout;

const unpaid = await fetch(url);
if (unpaid.status !== 402)
  throw new Error(`expected 402, got ${unpaid.status}: ${await unpaid.text()}`);
const quote = JSON.parse(
  Buffer.from(unpaid.headers.get("payment-required") ?? "", "base64").toString(),
) as { accepts: Array<{ amount: string }> };
const price = BigInt(quote.accepts[0]?.amount ?? "0");
const query = Object.fromEntries(
  [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
);
const ref = canonicalHash({ method: "GET", path: url.pathname, query }) as Hex;
console.log(`${label}: price ${price} USDC atomic; request ${ref}`);

const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const wallet = createWalletClient({
  account,
  chain: sepolia,
  transport: http(env.SEPOLIA_RPC_URL),
});
const tokenIn = payUsdc ? usdc : zeroAddress;
let amountIn = price;
if (!payUsdc) {
  const key = await pub.readContract({
    address: contract,
    abi: parseAbi([
      "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
      "function route(address a, address b) view returns (PoolKey)",
    ]),
    functionName: "route",
    args: [zeroAddress, usdc],
  });
  const { result } = await pub.simulateContract({
    address: env.V4_QUOTER_ADDRESS as Hex,
    abi: parseAbi([
      "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
      "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
      "function quoteExactOutputSingle(QuoteExactSingleParams params) returns (uint256 amountIn, uint256 gasEstimate)",
    ]),
    functionName: "quoteExactOutputSingle",
    args: [{ poolKey: key, zeroForOne: true, exactAmount: price, hookData: "0x" }],
    account,
  });
  amountIn = (result[0] * 101n) / 100n;
  console.log(`quote: ${result[0]} wei for ${price} USDC atomic; paying ${amountIn} wei`);
} else {
  const erc20 = parseAbi(["function approve(address, uint256) returns (bool)"]);
  const h = await wallet.writeContract({
    address: usdc,
    abi: erc20,
    functionName: "approve",
    args: [contract, price],
  });
  await pub.waitForTransactionReceipt({ hash: h });
}

const tx = await wallet.writeContract({
  address: contract,
  abi: ELF_CHECKOUT_ABI,
  functionName: "pay",
  args: [label, tokenIn, amountIn, price, ref],
  value: payUsdc ? 0n : amountIn,
});
const receipt = await pub.waitForTransactionReceipt({ hash: tx });
const [paid] = parseEventLogs({ abi: ELF_CHECKOUT_ABI, logs: receipt.logs, eventName: "Paid" });
console.log(`paid ${tx} (${receipt.status}): elf received ${paid?.args.amountOut} USDC atomic`);

// the elf reads the receipt through its own RPC node, which may lag a block: retry a 402 briefly
for (let i = 0; i < 6; i++) {
  const r = await fetch(url, { headers: { "X-CHECKOUT-TX": tx } });
  if (r.status === 402 && i < 5) {
    await new Promise((res) => setTimeout(res, 5000));
    continue;
  }
  console.log(`elf answered ${r.status}`);
  console.log(`receipt: ${r.headers.get("x-non-receipt")}`);
  console.log((await r.text()).slice(0, 600));
  if (r.status !== 200) process.exitCode = 1;
  break;
}
