import { type Address, createPublicClient, http, parseAbi, zeroAddress } from "viem";
import { sepolia } from "viem/chains";

/**
 * How much of `tokenIn` a buyer must send ElfCheckout so the elf receives `usdcOut` (PRD § Uniswap
 * spec: quotes come from the Trading API, from our backend only, or the v4 Quoter for hooked pools
 * the API does not route). ElfCheckout always swaps through the fleet pool, so a Trading API quote
 * is used only if its route goes through that pool (our ElfGateHook); otherwise the V4Quoter
 * prices the fleet pool directly.
 * Trading API shapes: https://trade-api.gateway.uniswap.org/v1/api.json (QuoteRequest,
 * ClassicQuote, V4PoolInRoute), read 2026-12-06.
 */
export interface QuoteDeps {
  rpcUrl: string;
  checkout: Address;
  usdc: Address;
  hook: Address;
  quoter: Address;
  apiKey?: string | undefined;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface CheckoutQuote {
  tokenIn: Address;
  usdcOut: string;
  amountIn: string;
  source: "trading-api" | "v4-quoter";
  /** Why the Trading API quote was not used, when it was not. */
  apiNote?: string;
  requestId?: string;
  routeString?: string;
}

const POOL_KEY =
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";

interface ApiQuote {
  requestId?: string;
  routing?: string;
  quote?: {
    input?: { amount?: string };
    routeString?: string;
    route?: Array<Array<{ type?: string; hooks?: string }>>;
  };
  errorCode?: string;
  detail?: string;
}

export async function quoteCheckout(
  deps: QuoteDeps,
  tokenIn: Address,
  usdcOut: bigint,
  swapper: Address,
): Promise<CheckoutQuote> {
  const base = { tokenIn, usdcOut: usdcOut.toString() };
  if (tokenIn.toLowerCase() === deps.usdc.toLowerCase()) {
    return { ...base, amountIn: usdcOut.toString(), source: "v4-quoter", apiNote: "no swap" };
  }
  let apiNote: string | undefined;
  if (deps.apiKey) {
    try {
      const r = await (deps.fetchImpl ?? fetch)(
        `${deps.apiUrl ?? "https://trade-api.gateway.uniswap.org/v1"}/quote`,
        {
          method: "POST",
          headers: {
            "x-api-key": deps.apiKey,
            "content-type": "application/json",
            accept: "application/json",
            "x-agent-info": JSON.stringify({
              decision_origin: "autonomous",
              integration_name: "naughtyornice-elf-checkout",
              version: "1",
            }),
          },
          body: JSON.stringify({
            type: "EXACT_OUTPUT",
            amount: usdcOut.toString(),
            tokenInChainId: sepolia.id,
            tokenOutChainId: sepolia.id,
            tokenIn,
            tokenOut: deps.usdc,
            swapper,
            protocols: ["V4"],
            hooksOptions: "V4_HOOKS_INCLUSIVE",
            routingPreference: "BEST_PRICE",
          }),
        },
      );
      const j = (await r.json()) as ApiQuote;
      const pools = j.quote?.route?.flat() ?? [];
      const viaFleet = pools.some((p) => p.hooks?.toLowerCase() === deps.hook.toLowerCase());
      if (!r.ok) apiNote = `trading api ${r.status} ${j.errorCode ?? ""} ${j.detail ?? ""}`.trim();
      else if (!viaFleet) apiNote = `trading api routed ${j.quote?.routeString ?? "elsewhere"}`;
      else if (j.quote?.input?.amount) {
        return {
          ...base,
          amountIn: j.quote.input.amount,
          source: "trading-api",
          ...(j.requestId && { requestId: j.requestId }),
          ...(j.quote.routeString && { routeString: j.quote.routeString }),
        };
      } else apiNote = "trading api quote had no input amount";
    } catch (err) {
      apiNote = `trading api unreachable: ${String(err)}`;
    }
  } else apiNote = "no UNISWAP_API_KEY";

  const pub = createPublicClient({ chain: sepolia, transport: http(deps.rpcUrl) });
  const key = await pub.readContract({
    address: deps.checkout,
    abi: parseAbi([POOL_KEY, "function route(address a, address b) view returns (PoolKey)"]),
    functionName: "route",
    args: [tokenIn, deps.usdc],
  });
  if (key.hooks === zeroAddress && key.tickSpacing === 0)
    throw new Error(`no route for ${tokenIn}`);
  const zeroForOne = key.currency0.toLowerCase() === tokenIn.toLowerCase();
  const { result } = await pub.simulateContract({
    address: deps.quoter,
    abi: parseAbi([
      POOL_KEY,
      "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
      "function quoteExactOutputSingle(QuoteExactSingleParams params) returns (uint256 amountIn, uint256 gasEstimate)",
    ]),
    functionName: "quoteExactOutputSingle",
    args: [{ poolKey: key, zeroForOne, exactAmount: usdcOut, hookData: "0x" }],
    account: swapper,
  });
  return {
    ...base,
    amountIn: result[0].toString(),
    source: "v4-quoter",
    ...(apiNote && { apiNote }),
  };
}
