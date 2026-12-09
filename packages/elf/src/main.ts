import { join } from "node:path";
import { MirrorLedgerSource, SepoliaCheckoutSource } from "@non/indexer";
import { type PolicyConfig, SpendLedger } from "@non/policy";
import {
  CmcClient,
  type PqMessage,
  pqKeysFromSeed,
  toAtomic,
  toMirrorTxId,
  USDC,
} from "@non/shared";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { BalanceMonitor } from "./balance.js";
import { Buyer } from "./buyer.js";
import { ElfEnv, epochClock, loadGenome } from "./config.js";
import { clientFor, parseEcdsaKey } from "./hedera.js";
import { DecisionWriter, HcsWriter, LedgerWriter } from "./ledger.js";
import { Mirror, MirrorNotFound } from "./mirror.js";
import { ModelRegistry } from "./models.js";
import { createPolicySigner } from "./policy-signer.js";
import { PqAttestor } from "./pq.js";
import { createElfApp } from "./server.js";
import { SERVICE_DEFS } from "./services/index.js";
import { restoreSpend } from "./spend.js";
import { loadSuppliers } from "./suppliers.js";

const MirrorTxResult = z.object({
  transactions: z.array(
    z.object({ result: z.string(), nonce: z.number(), scheduled: z.boolean() }),
  ),
});

const env = ElfEnv.parse(process.env);
const label = env.ELF_NAME.split(".")[0] as string;
const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), elf: label, event, ...data }));

async function main() {
  const genome = loadGenome(env.ELF_GENOME_PATH);
  const service = SERVICE_DEFS[genome.service];
  const allSuppliers = loadSuppliers(env.SUPPLIERS_PATH);
  const models = ModelRegistry.load(env.MODELS_PATH);
  const usdc = USDC[env.HEDERA_NETWORK];

  const key = parseEcdsaKey(env.ELF_PRIVATE_KEY);
  const evmAccount = privateKeyToAccount(`0x${key.toStringRaw()}`);
  const client = clientFor(env.HEDERA_NETWORK, { accountId: env.ELF_ACCOUNT_ID, key });
  const mirror = new Mirror(env.HEDERA_MIRROR_URL);
  // CoinMarketCap: market data for token-brief and news-to-signal, when CMC_API_KEY is set
  const cmc = CmcClient.fromEnv(process.env);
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

  const genomeSuppliers = genome.suppliers.map((id) => {
    const s = allSuppliers.get(id);
    if (!s) throw new Error(`genome supplier ${id} not registered`);
    return s;
  });
  // Inference suppliers: every supplier the genome's model (or its cheaper siblings) is sold by.
  const baseModel = models.get(genome.model);
  const inferenceSuppliers = new Map<string, NonNullable<ReturnType<typeof allSuppliers.get>>>();
  for (const id of new Set([baseModel.supplier, models.cheapestLike(genome.model).supplier])) {
    const s = allSuppliers.get(id);
    if (s?.provides !== "inference")
      throw new Error(`model supplier ${id} is not a registered inference supplier`);
    inferenceSuppliers.set(id, s);
  }

  const policy: PolicyConfig = {
    network: env.HEDERA_NETWORK,
    payer: env.ELF_ACCOUNT_ID,
    tokens: {
      [usdc.tokenId]: {
        perCall: toAtomic(genome.max_input_spend_per_call, usdc.decimals),
        perEpoch: toAtomic(env.ELF_EPOCH_INPUT_CAP_USDC, usdc.decimals),
      },
    },
    recipients: new Set([...genomeSuppliers, ...inferenceSuppliers.values()].map((s) => s.payTo)),
    feePayers,
  };
  const ledgerJournal = join(env.JOURNAL_DIR, `${label}-ledger.jsonl`);
  const ledger = new SpendLedger();
  const restored = restoreSpend(ledger, ledgerJournal, epoch(), env.HEDERA_NETWORK, usdc.tokenId);
  const writer = new LedgerWriter({
    client,
    topicId: env.NON_LEDGER_TOPIC_ID,
    account: evmAccount,
    journalPath: ledgerJournal,
    log,
  });
  const decisions = new DecisionWriter({
    client,
    topicId: env.ELF_DECISIONS_TOPIC_ID,
    account: evmAccount,
    journalPath: join(env.JOURNAL_DIR, `${label}-decisions.jsonl`),
    log,
  });
  // Post-quantum books for hybrid genomes (docs/POST_QUANTUM.md).
  let pq: PqAttestor | null = null;
  if ((genome.crypto ?? "classical") === "hybrid") {
    if (!env.ELF_PQ_SEED) throw new Error("genome crypto is hybrid: set ELF_PQ_SEED");
    pq = new PqAttestor({
      elf: env.ELF_NAME,
      keys: pqKeysFromSeed(`0x${env.ELF_PQ_SEED.replace(/^0x/, "")}`),
      sink: new HcsWriter<PqMessage>({
        client,
        topicId: env.ELF_DECISIONS_TOPIC_ID,
        journalPath: join(env.JOURNAL_DIR, `${label}-pq.jsonl`),
        label: "pq",
        log,
      }),
      existing: async () => {
        const bodies: string[] = [];
        const src = new MirrorLedgerSource(env.HEDERA_MIRROR_URL);
        for await (const m of src.wholeMessages(env.ELF_DECISIONS_TOPIC_ID)) bodies.push(m.body);
        return bodies;
      },
      log,
    });
    const attestor = pq;
    writer.onWritten = (line) => attestor.add(line);
    await attestor.start();
  }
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
    txResult: async (id) => {
      try {
        const r = await mirror.get(`/api/v1/transactions/${toMirrorTxId(id)}`, MirrorTxResult);
        return r.transactions.find((t) => t.nonce === 0 && !t.scheduled)?.result ?? null;
      } catch (err) {
        if (err instanceof MirrorNotFound) return null;
        throw err;
      }
    },
    log,
  });
  const balance = new BalanceMonitor({
    mirror,
    accountId: env.ELF_ACCOUNT_ID,
    tokenId: usdc.tokenId,
    lowAtomic: toAtomic(env.ELF_LOW_BALANCE_USDC, usdc.decimals),
    log,
  });
  balance.start();

  const app = createElfApp({
    name: env.ELF_NAME,
    basePath: env.ELF_BASE_PATH,
    network: env.HEDERA_NETWORK,
    accountId: env.ELF_ACCOUNT_ID,
    genome,
    service,
    publicUrl: env.PUBLIC_URL,
    ledgerTopicId: env.NON_LEDGER_TOPIC_ID,
    decisionsTopicId: env.ELF_DECISIONS_TOPIC_ID,
    facilitatorUrls: env.X402_FACILITATOR_URLS,
    mirror,
    cmc,
    buyer,
    writer,
    decisions,
    suppliers: genomeSuppliers,
    inferenceSuppliers,
    models,
    balance,
    maxPriceMultiple: env.ELF_MAX_PRICE_MULTIPLE,
    ...(pq && { pqKey: pq.keyHash }),
    ...(env.ERC8004_IDENTITY_REGISTRY && {
      identity: {
        registry: env.ERC8004_IDENTITY_REGISTRY as `0x${string}`,
        agentId: env.ELF_ERC8004_AGENT_ID,
      },
    }),
    ...(env.SEPOLIA_RPC_URL &&
      env.ELF_CHECKOUT_ADDRESS && {
        checkout: (() => {
          const src = new SepoliaCheckoutSource(
            env.SEPOLIA_RPC_URL,
            env.ELF_CHECKOUT_ADDRESS as Address,
            env.SEPOLIA_USDC_ADDRESS as Address,
          );
          return {
            contract: env.ELF_CHECKOUT_ADDRESS as Address,
            usdc: env.SEPOLIA_USDC_ADDRESS as Address,
            elfAddress: evmAccount.address,
            payments: (tx: Hex) => src.payments(tx),
          };
        })(),
      }),
    epoch,
    now: () => new Date(),
    log,
  });
  const server = app.listen(env.PORT, () =>
    log("elf.listening", {
      name: env.ELF_NAME,
      service: genome.service,
      port: env.PORT,
      basePath: env.ELF_BASE_PATH,
      account: env.ELF_ACCOUNT_ID,
      evm: evmAccount.address,
      feePayers: [...feePayers],
      restoredCostLines: restored,
    }),
  );
  const shutdown = async () => {
    server.close();
    balance.stop();
    await Promise.all([writer.flush(), decisions.flush(), pq?.stop()]).catch((err) =>
      log("hcs.flush_failed", { error: String(err) }),
    );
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
