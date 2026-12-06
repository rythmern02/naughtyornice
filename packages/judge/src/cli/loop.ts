import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  keccak256,
  pad,
  parseAbi,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { z } from "zod";

/**
 * Santa on duty: the epoch loop without a human (PRD § The epoch loop). Every minute it reads the
 * chain and does the next step for each closed epoch, so a restart picks up where it left off:
 *   1. no verdict on SantaEpoch         -> run-epoch <n> --publish
 *   2. published, challenge window over -> SantaEpoch.executeVerdict(n)
 *   3. executed, not sent over CCIP     -> bridge-epoch <n> all (send, wait for delivery, execute)
 *   4. delivered, not executed          -> bridge-epoch <n> execute
 * Every state is read on-chain (SantaEpoch.verdicts, VerdictBridge's VerdictSent log on Mirror
 * Node, VerdictReceiver.accepted), never from local files: a dyno's disk does not survive restarts.
 * Births need each child's Hedera account (bridge-epoch --children), which a person creates, so an
 * epoch with births stops at step 3 and says so.
 *   pnpm -F @non/judge santa-loop
 */
const Env = z.object({
  EPOCH_GENESIS_UNIX: z.coerce.number().int(),
  EPOCH_SECONDS: z.coerce.number().int().positive(),
  HEDERA_MIRROR_URL: z.url(),
  HEDERA_TESTNET_RPC_URL: z.string().default("https://testnet.hashio.io/api"),
  SEPOLIA_RPC_URL: z.url(),
  SANTA_EPOCH_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  SANTA_OPERATOR_PRIVATE_KEY: z.string().min(1),
  VERDICT_BRIDGE_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  VERDICT_RECEIVER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  EVIDENCE_DIR: z.string().default("../../evidence/verdicts"),
  /** Epochs before this were judged by hand; the loop leaves them alone. */
  SANTA_LOOP_FROM_EPOCH: z.coerce.number().int().min(0).default(3),
  SANTA_LOOP_POLL_S: z.coerce.number().int().min(15).default(60),
  /** Heroku's runtime-dyno-metadata: the deployed commit, recorded as the verdict's judgeVersion. */
  HEROKU_SLUG_COMMIT: z.string().optional(),
});
const env = Env.parse(process.env);
const log = (msg: string) => console.log(`[santa ${new Date().toISOString()}] ${msg}`);

const hedera = defineChain({
  id: 296,
  name: "Hedera testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [env.HEDERA_TESTNET_RPC_URL] } },
});
const hpub = createPublicClient({ chain: hedera, transport: http() });
const spub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
const operator = privateKeyToAccount(`0x${env.SANTA_OPERATOR_PRIVATE_KEY.replace(/^0x/, "")}`);
const hwallet = createWalletClient({ account: operator, chain: hedera, transport: http() });

const EPOCH_ABI = parseAbi([
  "function verdicts(uint256) view returns (bytes32 hash, uint64 publishedAt, bool executed)",
  "function challengeWindow() view returns (uint256)",
  "function executeVerdict(uint256 epoch)",
]);
const RECEIVER_ABI = parseAbi([
  "function accepted(uint256) view returns (bytes32 verdictHash, bytes32 actionsHash, bool executed)",
]);
const SENT_TOPIC = keccak256(toHex("VerdictSent(uint256,bytes32,bytes32,bytes32,uint256)"));
const ZERO = `0x${"0".repeat(64)}`;

/** Run one of this package's CLIs to completion, in this package's directory. */
function cli(script: string, args: string[]): boolean {
  log(`$ ${script} ${args.join(" ")}`);
  const r = spawnSync(process.execPath, [`dist/cli/${script}.js`, ...args], {
    stdio: "inherit",
    env: { ...process.env, JUDGE_VERSION: process.env.JUDGE_VERSION ?? env.HEROKU_SLUG_COMMIT },
  });
  if (r.status !== 0) log(`${script} exited ${r.status ?? r.signal}`);
  return r.status === 0;
}

/** Has VerdictBridge already sent this epoch over CCIP? (Its VerdictSent log, on Mirror Node.) */
async function sentOverCcip(epoch: number): Promise<boolean> {
  // Mirror Node only filters topics inside a time range; a send always follows the epoch's close
  const closedAt = env.EPOCH_GENESIS_UNIX + (epoch + 1) * env.EPOCH_SECONDS;
  const now = Math.min(Math.ceil(Date.now() / 1000), closedAt + 6 * 86_400);
  const url = `${env.HEDERA_MIRROR_URL}/api/v1/contracts/${env.VERDICT_BRIDGE_ADDRESS}/results/logs?topic0=${SENT_TOPIC}&topic1=${pad(toHex(epoch))}&timestamp=gte:${closedAt}&timestamp=lte:${now}&limit=1`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`mirror ${r.status} ${url}`);
  const j = (await r.json()) as { logs?: unknown[] };
  return (j.logs?.length ?? 0) > 0;
}

/** The verdict file the bridge reads; rebuilt from the published verdict if the disk lost it. */
function ensureEvidence(epoch: number): { births: number } | null {
  const file = `${env.EVIDENCE_DIR}/epoch-${epoch}.json`;
  if (!existsSync(file) && !cli("run", [String(epoch), "--verify"])) return null;
  const { verdict } = JSON.parse(readFileSync(file, "utf8")) as { verdict: { births: unknown[] } };
  return { births: verdict.births.length };
}

const blocked = new Set<number>();
const finished = new Set<number>();
async function step(epoch: number): Promise<void> {
  const [, publishedAt, executed] = await hpub.readContract({
    address: env.SANTA_EPOCH_ADDRESS as Hex,
    abi: EPOCH_ABI,
    functionName: "verdicts",
    args: [BigInt(epoch)],
  });
  if (publishedAt === 0n) {
    log(`epoch ${epoch}: closed, no verdict yet: judging`);
    cli("run", [String(epoch), "--publish"]);
    return;
  }
  if (!executed) {
    const window = await hpub.readContract({ address: env.SANTA_EPOCH_ADDRESS as Hex, abi: EPOCH_ABI, functionName: "challengeWindow" });
    // Hedera's block.timestamp lags wall time by a block or two: wait a little past the window
    if (Date.now() / 1000 < Number(publishedAt + window) + 20) return;
    log(`epoch ${epoch}: challenge window over: executing the verdict`);
    const tx = await hwallet.writeContract({
      address: env.SANTA_EPOCH_ADDRESS as Hex,
      abi: EPOCH_ABI,
      functionName: "executeVerdict",
      args: [BigInt(epoch)],
      gas: 120_000n,
    });
    const r = await hpub.waitForTransactionReceipt({ hash: tx });
    log(`epoch ${epoch}: executeVerdict ${tx} (${r.status})`);
    return;
  }
  const [verdictHash, , delivered] = await spub.readContract({
    address: env.VERDICT_RECEIVER_ADDRESS as Hex,
    abi: RECEIVER_ABI,
    functionName: "accepted",
    args: [BigInt(epoch)],
  });
  if (verdictHash !== ZERO && delivered) {
    if (!finished.has(epoch)) log(`epoch ${epoch}: done (judged, executed, applied on Sepolia)`);
    finished.add(epoch);
    return;
  }
  if (blocked.has(epoch)) return;
  const ev = ensureEvidence(epoch);
  if (!ev) return;
  if (ev.births > 0) {
    blocked.add(epoch);
    log(`epoch ${epoch}: ${ev.births} birth(s) need child accounts: bridge it by hand with bridge-epoch ${epoch} all --children <file>`);
    return;
  }
  if (verdictHash !== ZERO) {
    log(`epoch ${epoch}: delivered on Sepolia, applying it`);
    cli("bridge", [String(epoch), "execute"]);
    return;
  }
  if (await sentOverCcip(epoch)) return; // in flight: CCIP delivers within minutes
  log(`epoch ${epoch}: executed on Hedera: sending it to Sepolia over CCIP`);
  cli("bridge", [String(epoch), "all"]);
}

let busy = false;
async function tick(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const now = Math.floor(Date.now() / 1000);
    const lastClosed = Math.floor((now - env.EPOCH_GENESIS_UNIX) / env.EPOCH_SECONDS) - 1;
    for (let e = Math.max(env.SANTA_LOOP_FROM_EPOCH, lastClosed - 3); e <= lastClosed; e++) {
      try {
        await step(e);
      } catch (err) {
        log(`epoch ${e}: ${(err as Error).message.split("\n")[0]}`);
      }
    }
  } finally {
    busy = false;
  }
}

log(`on duty from epoch ${env.SANTA_LOOP_FROM_EPOCH}, every ${env.SANTA_LOOP_POLL_S}s`);
await tick();
setInterval(tick, env.SANTA_LOOP_POLL_S * 1000);
