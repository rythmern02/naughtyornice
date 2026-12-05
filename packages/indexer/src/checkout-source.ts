import {
  type Address,
  createPublicClient,
  type Hex,
  http,
  parseAbi,
  parseEventLogs,
  TransactionReceiptNotFoundError,
} from "viem";
import { sepolia } from "viem/chains";
import type { CheckoutPayment, CheckoutSource } from "./reconcile.js";

export const ELF_CHECKOUT_ABI = parseAbi([
  "event Paid(string label, address indexed elf, address indexed payer, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut, bytes32 indexed ref)",
  "function pay(string label, address tokenIn, uint256 amountIn, uint256 minOut, bytes32 ref) payable returns (uint256)",
  "function assetFor(string label, address tokenIn) view returns (address)",
]);

/** Sepolia checkout payments over JSON-RPC: `Paid` events emitted by one ElfCheckout. */
export class SepoliaCheckoutSource implements CheckoutSource {
  private readonly client;

  constructor(
    rpcUrl: string,
    readonly checkout: Address,
    readonly usdc: Address,
  ) {
    this.client = createPublicClient({ chain: sepolia, transport: http(rpcUrl) });
  }

  async payments(txHash: Hex) {
    let receipt: Awaited<ReturnType<typeof this.client.getTransactionReceipt>>;
    try {
      receipt = await this.client.getTransactionReceipt({ hash: txHash });
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError)
        return { status: "missing" as const, timestamp: 0, paid: [] };
      throw err;
    }
    const block = await this.client.getBlock({ blockNumber: receipt.blockNumber });
    const paid: CheckoutPayment[] = parseEventLogs({
      abi: ELF_CHECKOUT_ABI,
      logs: receipt.logs.filter((l) => l.address.toLowerCase() === this.checkout.toLowerCase()),
      eventName: "Paid",
    }).map((e) => ({
      elf: e.args.elf,
      payer: e.args.payer,
      tokenOut: e.args.tokenOut,
      amountOut: e.args.amountOut,
      ref: e.args.ref,
    }));
    return { status: receipt.status, timestamp: Number(block.timestamp), paid };
  }
}
