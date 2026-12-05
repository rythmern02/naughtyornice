import { z } from "zod";
import { callElf, hederaSigner } from "../index.js";

const Env = z.object({
  BUYER_ACCOUNT_ID: z.string().regex(/^0\.0\.\d+$/),
  BUYER_PRIVATE_KEY: z.string().min(1),
  BUYER_KEY_TYPE: z.enum(["ecdsa", "ed25519"]).default("ecdsa"),
  BUYER_MAX_AMOUNT: z.coerce.bigint().default(100_000n),
  HEDERA_NETWORK: z.enum(["hedera:testnet", "hedera:mainnet"]).default("hedera:testnet"),
});
const url = process.argv[2];
if (!url) {
  console.error("usage: pnpm -F @non/client call <elf-url>");
  process.exit(2);
}
const env = Env.parse(process.env);
const result = await callElf({
  url,
  signer: hederaSigner(env.BUYER_ACCOUNT_ID, env.BUYER_PRIVATE_KEY, {
    keyType: env.BUYER_KEY_TYPE,
    network: env.HEDERA_NETWORK,
  }),
  maxAmount: env.BUYER_MAX_AMOUNT,
  network: env.HEDERA_NETWORK,
});
console.log(JSON.stringify(result, null, 2));
process.exit(result.status === 200 && result.receiptMatches ? 0 : 1);
