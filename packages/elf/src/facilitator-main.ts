import { readFileSync } from "node:fs";
import { HEDERA_MAINNET, HEDERA_TESTNET, HederaEntityId } from "@non/shared";
import { z } from "zod";
import { createFacilitatorApp } from "./facilitator.js";
import { parseEcdsaKey } from "./hedera.js";

const Env = z.object({
  HEDERA_NETWORK: z.enum([HEDERA_TESTNET, HEDERA_MAINNET]),
  FACILITATOR_FEE_PAYER_ACCOUNT_ID: HederaEntityId,
  FACILITATOR_FEE_PAYER_PRIVATE_KEY: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
  FLEET_PATH: z.string().default("../../fleet/elves.json"),
  FACILITATOR_PORT: z.coerce.number().int().positive().default(8403),
});
const env = Env.parse(process.env);
const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));

const FleetFile = z.array(z.object({ name: z.string(), hederaAccountId: HederaEntityId }));
// Re-read on every request so newly born elves are served without a restart.
const allowedPayTo = () =>
  new Set(
    FleetFile.parse(JSON.parse(readFileSync(env.FLEET_PATH, "utf8"))).map((e) => e.hederaAccountId),
  );

createFacilitatorApp({
  network: env.HEDERA_NETWORK,
  feePayer: env.FACILITATOR_FEE_PAYER_ACCOUNT_ID,
  feePayerKey: parseEcdsaKey(env.FACILITATOR_FEE_PAYER_PRIVATE_KEY),
  allowedPayTo,
  log,
}).listen(env.FACILITATOR_PORT, () =>
  log("facilitator.listening", {
    port: env.FACILITATOR_PORT,
    feePayer: env.FACILITATOR_FEE_PAYER_ACCOUNT_ID,
  }),
);
