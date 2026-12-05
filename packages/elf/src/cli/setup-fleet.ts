/**
 * Fleet setup on testnet: one Hedera account and one `non.decisions.<label>` topic per genome in
 * fleet/genomes. Idempotent: every step checks Mirror Node or .env first. Never prints keys.
 *
 *   pnpm --filter @non/elf setup:fleet                  # keys, status, topics for funded elves
 *   pnpm --filter @non/elf setup:fleet --fund-hbar 3    # also create missing accounts, paid by
 *                                                       # the fee payer (human checkpoint: funding)
 *
 * Per elf:
 *  1. ELF_<LABEL>_PRIVATE_KEY in .env (tinsel reuses ELF_PRIVATE_KEY; others are generated here).
 *  2. Account resolved by its EVM alias. Missing accounts are reported, or created with --fund-hbar.
 *  3. USDC associated (self-paid, which also finalises a faucet-made hollow account).
 *  4. Decisions topic: paid by the elf, submit key = elf key, no admin key (cannot be deleted).
 *  5. fleet/elves.json updated with the account and topic.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenAssociateTransaction,
  TokenId,
  TopicCreateTransaction,
} from "@hiero-ledger/sdk";
import { TOPIC_MEMO, USDC } from "@non/shared";
import { keyVarOf } from "../fleet-main.js";
import { parseEcdsaKey } from "../hedera.js";

const ENV_PATH = "../../.env";
const FLEET_PATH = "../../fleet/elves.json";
const GENOME_DIR = "../../fleet/genomes";
const MIRROR = process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
const usdc = USDC["hedera:testnet"].tokenId;

const fundIdx = process.argv.indexOf("--fund-hbar");
const fundHbar = fundIdx > 0 ? Number(process.argv[fundIdx + 1]) : 0;
if (fundIdx > 0 && !(fundHbar > 0 && fundHbar <= 10))
  throw new Error("--fund-hbar takes 0 < n <= 10");

const readEnv = () =>
  Object.fromEntries(
    readFileSync(ENV_PATH, "utf8")
      .split("\n")
      .filter((l) => l.includes("=") && !l.startsWith("#"))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  ) as Record<string, string>;

function setEnv(key: string, value: string) {
  const lines = readFileSync(ENV_PATH, "utf8").split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.splice(lines.at(-1) === "" ? lines.length - 1 : lines.length, 0, `${key}=${value}`);
  writeFileSync(ENV_PATH, lines.join("\n"), { mode: 0o600 });
}

async function mirror(path: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(`${MIRROR}${path}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`mirror ${path}: ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

async function waitForAccount(evm: string, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const a = await mirror(`/api/v1/accounts/${evm}`);
    if (a) return a;
    await new Promise((r) => setTimeout(r, 3_000));
  }
  throw new Error(`mirror never showed ${evm}`);
}

type FleetRow = { name: string; hederaAccountId: string; decisionsTopicId?: string };
const fleet = JSON.parse(readFileSync(FLEET_PATH, "utf8")) as FleetRow[];
const labels = readdirSync(GENOME_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -5))
  .sort();

let env = readEnv();
const fpKey = parseEcdsaKey(env.FACILITATOR_FEE_PAYER_PRIVATE_KEY ?? "");
const fpId = env.FACILITATOR_FEE_PAYER_ACCOUNT_ID ?? "";
const summary: Array<Record<string, unknown>> = [];

for (const label of labels) {
  const name = `${label}.elves.naughtyornice.eth`;
  const keyVar = keyVarOf(label);
  if (!env[keyVar]) {
    // tinsel predates the fleet: its key lives in ELF_PRIVATE_KEY
    const existing = label === "tinsel" ? env.ELF_PRIVATE_KEY : undefined;
    setEnv(keyVar, existing ?? PrivateKey.generateECDSA().toStringRaw());
    env = readEnv();
  }
  const key = parseEcdsaKey(env[keyVar] ?? "");
  const evm = `0x${key.publicKey.toEvmAddress()}`;
  const tx: Record<string, string> = {};

  let acct = await mirror(`/api/v1/accounts/${evm}`);
  if (!acct && fundHbar > 0) {
    const fp = Client.forTestnet().setOperator(AccountId.fromString(fpId), fpKey);
    const r = await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key)
      .setInitialBalance(new Hbar(fundHbar))
      .setAccountMemo(`naughtyornice elf ${label}`)
      .execute(fp);
    await r.getReceipt(fp);
    fp.close();
    tx.accountCreate = r.transactionId.toString();
    acct = await waitForAccount(evm);
  }
  if (!acct) {
    summary.push({
      label,
      evm,
      status: "unfunded: fund this EVM address, or rerun with --fund-hbar",
    });
    continue;
  }
  const id = String(acct.account);
  const bal = acct.balance as { balance: number; tokens: { token_id: string }[] };
  const c = Client.forTestnet().setOperator(AccountId.fromString(id), key);

  if (!bal.tokens.some((t) => t.token_id === usdc)) {
    const r = await new TokenAssociateTransaction()
      .setAccountId(id)
      .setTokenIds([TokenId.fromString(usdc)])
      .execute(c);
    await r.getReceipt(c);
    tx.associateUsdc = r.transactionId.toString();
  }

  let row = fleet.find((e) => e.name === name);
  if (!row) {
    row = { name, hederaAccountId: id };
    fleet.push(row);
  }
  row.hederaAccountId = id;
  if (!row.decisionsTopicId) {
    const r = await new TopicCreateTransaction()
      .setTopicMemo(TOPIC_MEMO.decisions(label))
      .setSubmitKey(key.publicKey)
      .execute(c);
    row.decisionsTopicId = (await r.getReceipt(c)).topicId?.toString() ?? "";
    tx.decisionsTopicCreate = r.transactionId.toString();
  }
  c.close();
  writeFileSync(FLEET_PATH, `${JSON.stringify(fleet, null, 2)}\n`);
  summary.push({
    label,
    account: id,
    evm,
    hbar: bal.balance / 1e8,
    decisionsTopic: row.decisionsTopicId,
    tx,
  });
}

console.log(JSON.stringify(summary, null, 2));
