import { type PolicyConfig, SpendLedger } from "@non/policy";
import { toAtomic, USDC } from "@non/shared";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { privateKeyToAccount } from "viem/accounts";
import { Buyer } from "./buyer.js";
import { ElfEnv, epochClock, loadGenome } from "./config.js";
import { clientFor, parseEcdsaKey } from "./hedera.js";
import { parseModelGene, X402ChatInference } from "./inference.js";
import { LedgerWriter } from "./ledger.js";
import { Mirror } from "./mirror.js";
import { createPolicySigner } from "./policy-signer.js";
import { createElfApp } from "./server.js";
import { loadSuppliers } from "./suppliers.js";

const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));

async function main() {
  const env = ElfEnv.parse(process.env);
  const genome = loadGenome(env.ELF_GENOME_PATH);
  if (genome.service !== "token-brief") throw new Error("phase 1 runtime serves token-brief only");
  const suppliers = loadSuppliers(env.SUPPLIERS_PATH);
  const usdc = USDC[env.HEDERA_NETWORK];

  const key = parseEcdsaKey(env.ELF_PRIVATE_KEY);
  const evmAccount = privateKeyToAccount(`0x${key.toStringRaw()}`);
  const client = clientFor(env.HEDERA_NETWORK, { accountId: env.ELF_ACCOUNT_ID, key });
  const mirror = new Mirror(env.HEDERA_MIRROR_URL);
  const epoch = epochClock(env.EPOCH_GENESIS_UNIX, env.EPOCH_SECONDS);

  // Fee payers we accept on transfers we sign: the ones the configured facilitators advertise.
  const feePayers = new Set<string>();
  for (const url of env.X402_FACILITATOR_URLS) {
    try {
      const supported = await new HTTPFacilitatorClient({ url }).getSupported();
      for (const k of supported.kinds) {
        if (k.network === env.HEDERA_NETWORK && typeof k.extra?.feePayer === "string")
          feePayers.add(k.extra.feePayer);
      }
    } catch (err) {
      log("facilitator.unreachable", { url, error: String(err) });
    }
  }
  if (feePayers.size === 0) throw new Error("no facilitator reachable");

  const model = parseModelGene(genome.model);
  const inferenceSupplier = suppliers.get(model.supplierId);
  if (!inferenceSupplier) throw new Error(`model supplier ${model.supplierId} not registered`);
  const genomeSuppliers = genome.suppliers.map((id) => {
    const s = suppliers.get(id);
    if (!s) throw new Error(`genome supplier ${id} not registered`);
    return s;
  });
  const priceSupplier = genomeSuppliers.find((s) => s.provides === "price") ?? null;

  const policy: PolicyConfig = {
    network: env.HEDERA_NETWORK,
    payer: env.ELF_ACCOUNT_ID,
    tokens: {
      [usdc.tokenId]: {
        perCall: toAtomic(genome.max_input_spend_per_call, usdc.decimals),
        perEpoch: toAtomic(env.ELF_EPOCH_INPUT_CAP_USDC, usdc.decimals),
      },
    },
    recipients: new Set([inferenceSupplier, ...genomeSuppliers].map((s) => s.payTo)),
    feePayers,
  };
  const ledger = new SpendLedger();
  const writer = new LedgerWriter({
    client,
    topicId: env.NON_LEDGER_TOPIC_ID,
    account: evmAccount,
    journalPath: env.JOURNAL_PATH,
    log,
  });
  const buyer = new Buyer({
    elf: env.ELF_NAME,
    usdcTokenId: usdc.tokenId,
    policy,
    ledger,
    signer: (onReserved) =>
      createPolicySigner({
        client,
        accountId: env.ELF_ACCOUNT_ID,
        key,
        policy,
        ledger,
        epoch,
        onReserved,
      }),
    writer,
    epoch,
    log,
  });
  const inference = Object.assign(new X402ChatInference(model.model, inferenceSupplier, buyer), {
    maxCostAtomic: BigInt(inferenceSupplier.maxAmount),
  });

  const app = createElfApp({
    name: env.ELF_NAME,
    network: env.HEDERA_NETWORK,
    accountId: env.ELF_ACCOUNT_ID,
    genome,
    publicUrl: env.PUBLIC_URL,
    ledgerTopicId: env.NON_LEDGER_TOPIC_ID,
    facilitatorUrls: env.X402_FACILITATOR_URLS,
    mirror,
    buyer,
    writer,
    priceSupplier,
    inference,
    epoch,
    now: () => new Date(),
    log,
  });
  const server = app.listen(env.PORT, () =>
    log("elf.listening", {
      name: env.ELF_NAME,
      port: env.PORT,
      account: env.ELF_ACCOUNT_ID,
      evm: evmAccount.address,
      feePayers: [...feePayers],
    }),
  );
  const shutdown = async () => {
    server.close();
    await writer.flush().catch((err) => log("ledger.flush_failed", { error: String(err) }));
    client.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  log("elf.fatal", { error: String(err), stack: (err as Error).stack });
  process.exit(1);
});
