/**
 * One-time testnet setup, run after a human funded the two EVM addresses from the faucet
 * (which auto-creates hollow accounts). Idempotent: each step checks Mirror Node first.
 *  1. Resolve account IDs for the elf and fee-payer keys.
 *  2. Finalise both hollow accounts with a self-paid transaction signed by their key
 *     (elf: associate testnet USDC; fee payer: set the account memo).
 *  3. Create the `non.ledger` topic (paid by the elf; no admin key, so it can never be deleted).
 *  4. Write account and topic IDs into .env and the elf into fleet/elves.json.
 * Never prints keys.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  AccountId,
  AccountUpdateTransaction,
  Client,
  type PrivateKey,
  TokenAssociateTransaction,
  TokenId,
  TopicCreateTransaction,
} from "@hiero-ledger/sdk";
import { TOPIC_MEMO, USDC } from "@non/shared";
import { parseEcdsaKey } from "../hedera.js";

const ENV_PATH = "../../.env";
const FLEET_PATH = "../../fleet/elves.json";
const MIRROR = process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
const usdc = USDC["hedera:testnet"].tokenId;

function setEnv(key: string, value: string) {
  const lines = readFileSync(ENV_PATH, "utf8").split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  writeFileSync(ENV_PATH, lines.join("\n"), { mode: 0o600 });
}

async function mirror(path: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(`${MIRROR}${path}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`mirror ${path}: ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

async function resolve(label: string, key: PrivateKey) {
  const evm = `0x${key.publicKey.toEvmAddress()}`;
  const acct = await mirror(`/api/v1/accounts/${evm}`);
  if (!acct) throw new Error(`${label}: no account for ${evm} yet — fund it from the faucet first`);
  const id = String(acct.account);
  const balance = (acct.balance as { balance: number }).balance;
  const hollow = acct.key === null;
  console.log(`${label}: ${id} (${evm}) balance ${balance / 1e8} HBAR${hollow ? ", hollow" : ""}`);
  return { id, evm, hollow, tokens: (acct.balance as { tokens: { token_id: string }[] }).tokens };
}

function client(id: string, key: PrivateKey) {
  return Client.forTestnet().setOperator(AccountId.fromString(id), key);
}

const env = Object.fromEntries(
  readFileSync(ENV_PATH, "utf8")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const elfKey = parseEcdsaKey(env.ELF_PRIVATE_KEY ?? "");
const fpKey = parseEcdsaKey(env.FACILITATOR_FEE_PAYER_PRIVATE_KEY ?? "");

const elf = await resolve("elf", elfKey);
const fp = await resolve("fee payer", fpKey);
const elfClient = client(elf.id, elfKey);
const fpClient = client(fp.id, fpKey);

const tx: Record<string, string> = {};
if (!elf.tokens.some((t) => t.token_id === usdc)) {
  const r = await new TokenAssociateTransaction()
    .setAccountId(elf.id)
    .setTokenIds([TokenId.fromString(usdc)])
    .execute(elfClient);
  await r.getReceipt(elfClient);
  tx.elfAssociateUsdc = r.transactionId.toString();
  console.log(`elf associated with USDC ${usdc}: ${tx.elfAssociateUsdc}`);
}
if (fp.hollow) {
  const r = await new AccountUpdateTransaction()
    .setAccountId(fp.id)
    .setAccountMemo("naughtyornice x402 fee payer")
    .execute(fpClient);
  await r.getReceipt(fpClient);
  tx.feePayerFinalise = r.transactionId.toString();
  console.log(`fee payer finalised: ${tx.feePayerFinalise}`);
}
let ledgerTopic = env.NON_LEDGER_TOPIC_ID ?? "";
if (!ledgerTopic) {
  const r = await new TopicCreateTransaction().setTopicMemo(TOPIC_MEMO.ledger).execute(elfClient);
  const receipt = await r.getReceipt(elfClient);
  ledgerTopic = receipt.topicId?.toString() ?? "";
  tx.ledgerTopicCreate = r.transactionId.toString();
  console.log(`created ${TOPIC_MEMO.ledger}: ${ledgerTopic} (${tx.ledgerTopicCreate})`);
}

setEnv("ELF_ACCOUNT_ID", elf.id);
setEnv("FACILITATOR_FEE_PAYER_ACCOUNT_ID", fp.id);
setEnv("NON_LEDGER_TOPIC_ID", ledgerTopic);
const fleet = JSON.parse(readFileSync(FLEET_PATH, "utf8")) as Array<{
  name: string;
  hederaAccountId: string;
}>;
const name = env.ELF_NAME ?? "";
if (!fleet.some((e) => e.name === name)) {
  fleet.push({ name, hederaAccountId: elf.id });
  writeFileSync(FLEET_PATH, `${JSON.stringify(fleet, null, 2)}\n`);
}
console.log(JSON.stringify({ elf: elf.id, feePayer: fp.id, ledgerTopic, tx }, null, 2));
elfClient.close();
fpClient.close();
