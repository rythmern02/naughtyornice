import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { EpochVerdictMessage } from "@non/shared";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  parseAbi,
  parseEventLogs,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { z } from "zod";
import { actionsFromVerdict, actionsHash } from "../actions.js";

/**
 * Carry one executed epoch verdict to the ENS subtree on Sepolia (PRD § The epoch loop, steps 7-8):
 *   send    - the Santa operator calls VerdictBridge.send on Hedera (CCIP message: epoch,
 *             verdict hash, actions hash; fee in LINK held by the bridge);
 *   wait    - poll VerdictReceiver.accepted(epoch) on Sepolia until CCIP delivers it;
 *   execute - anyone presents the actions to VerdictReceiver.execute; the hashes must match.
 * Actions are recomputed from the judge's verdict file (evidence/verdicts/epoch-N.json).
 * Births need each child's Hedera EVM alias: --children <json file of { "<child name>": "0x…" }>.
 *   pnpm -F @non/judge bridge-epoch <epoch> [send|execute|all] [--children file]
 */
const Env = z.object({
  SANTA_OPERATOR_PRIVATE_KEY: z.string(),
  SEPOLIA_DEPLOYER_PRIVATE_KEY: z.string(),
  SEPOLIA_RPC_URL: z.url(),
  VERDICT_BRIDGE_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  VERDICT_RECEIVER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  HEDERA_TESTNET_RPC_URL: z.string().default("https://testnet.hashio.io/api"),
  EVIDENCE_DIR: z.string().default("../../evidence/verdicts"),
  /** How long to wait for CCIP delivery before giving up (it "can take several minutes"). */
  BRIDGE_WAIT_SECONDS: z.coerce.number().int().positive().default(3600),
});
const env = Env.parse(process.env);
const args = process.argv.slice(2);
const epochArg = args.find((a) => /^\d+$/.test(a));
if (epochArg === undefined) throw new Error("usage: bridge-epoch <epoch> [send|execute|all]");
const epoch = BigInt(epochArg);
const mode = args.find((a) => ["send", "execute", "all"].includes(a)) ?? "all";
const childrenIdx = args.indexOf("--children");
const childAccounts: Record<string, Hex> =
  childrenIdx >= 0 ? JSON.parse(readFileSync(args[childrenIdx + 1] as string, "utf8")) : {};

const file = `${env.EVIDENCE_DIR}/epoch-${epoch}.json`;
const { hash: verdictHash, verdict } = JSON.parse(readFileSync(file, "utf8")) as {
  hash: Hex;
  verdict: EpochVerdictMessage;
};
const actions = actionsFromVerdict(verdict, childAccounts);
const aHash = actionsHash(actions);
console.log(
  `epoch ${epoch}: verdict ${verdictHash}; actions ${aHash} (${actions.prunes.length} prunes, ${actions.births.length} births, ${actions.statuses.length} statuses)`,
);

const tuple = (components: string) => `(${components})[]`;
const PRUNES = tuple("string label, string books");
const BIRTHS = tuple("string label, address account, bytes32 genomeHash, string parent");
const STATUSES = tuple("string label, string verdict");
const bridgeAbi = parseAbi([
  `function send(uint256 epoch, ${PRUNES} prunes, ${BIRTHS} births, ${STATUSES} statuses) returns (bytes32)`,
  "function quote(uint256 epoch, bytes32 verdictHash, bytes32 actionsHash) view returns (uint256)",
  "function lastEpoch() view returns (uint256)",
  "function anySent() view returns (bool)",
  "event VerdictSent(uint256 indexed epoch, bytes32 verdictHash, bytes32 actionsHash, bytes32 messageId, uint256 fee)",
]);
const receiverAbi = parseAbi([
  "function accepted(uint256) view returns (bytes32 verdictHash, bytes32 actionsHash, bool executed)",
  `function execute(uint256 epoch, ${PRUNES} prunes, ${BIRTHS} births, ${STATUSES} statuses)`,
]);
const key = (raw: string) => privateKeyToAccount(`0x${raw.replace(/^0x/, "")}` as Hex);
const evidence: Record<string, unknown> = {
  epoch: Number(epoch),
  verdictHash,
  actionsHash: aHash,
  actions,
};
const outFile = `${env.EVIDENCE_DIR}/epoch-${epoch}-bridge.json`;
if (existsSync(outFile)) Object.assign(evidence, JSON.parse(readFileSync(outFile, "utf8")));
const save = () => writeFileSync(outFile, `${JSON.stringify(evidence, null, 2)}\n`);

if (mode !== "execute") {
  const hedera = defineChain({
    id: 296,
    name: "Hedera testnet",
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [env.HEDERA_TESTNET_RPC_URL] } },
  });
  const hpub = createPublicClient({ chain: hedera, transport: http() });
  const wallet = createWalletClient({
    account: key(env.SANTA_OPERATOR_PRIVATE_KEY),
    chain: hedera,
    transport: http(),
  });
  const bridge = env.VERDICT_BRIDGE_ADDRESS as Hex;
  const fee = await hpub.readContract({
    address: bridge,
    abi: bridgeAbi,
    functionName: "quote",
    args: [epoch, verdictHash, aHash],
  });
  console.log(`CCIP fee ${fee} (LINK atomic, 18 dp)`);
  const call = {
    address: bridge,
    abi: bridgeAbi,
    functionName: "send",
    args: [epoch, actions.prunes, actions.births, actions.statuses],
  } as const;
  await hpub.simulateContract({ ...call, account: wallet.account }); // surfaces a revert reason
  const tx = await wallet.writeContract({ ...call, gas: 1_500_000n });
  const r = await hpub.waitForTransactionReceipt({ hash: tx });
  if (r.status !== "success") throw new Error(`VerdictBridge.send ${tx} reverted`);
  const [sent] = parseEventLogs({ abi: bridgeAbi, logs: r.logs, eventName: "VerdictSent" });
  console.log(`sent ${tx}; CCIP message ${sent?.args.messageId}`);
  Object.assign(evidence, {
    hederaSendTx: tx,
    ccipMessageId: sent?.args.messageId,
    feeLinkAtomic: sent?.args.fee.toString(),
    sentAt: new Date().toISOString(),
  });
  save();
}

if (mode !== "send") {
  const spub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL) });
  const receiver = env.VERDICT_RECEIVER_ADDRESS as Hex;
  const deadline = Date.now() + env.BRIDGE_WAIT_SECONDS * 1000;
  let acc: readonly [Hex, Hex, boolean];
  for (;;) {
    acc = await spub.readContract({
      address: receiver,
      abi: receiverAbi,
      functionName: "accepted",
      args: [epoch],
    });
    if (acc[1] !== `0x${"0".repeat(64)}`) break;
    if (Date.now() > deadline) throw new Error(`epoch ${epoch} not delivered on Sepolia yet`);
    await new Promise((res) => setTimeout(res, 30_000));
  }
  if (acc[0] !== verdictHash || acc[1] !== aHash) {
    throw new Error(`delivered hashes ${acc[0]}/${acc[1]} differ from ${verdictHash}/${aHash}`);
  }
  console.log(`delivered on Sepolia${acc[2] ? " (already executed)" : ""}`);
  evidence.deliveredSeenAt = evidence.deliveredSeenAt ?? new Date().toISOString();
  if (!acc[2]) {
    const wallet = createWalletClient({
      account: key(env.SEPOLIA_DEPLOYER_PRIVATE_KEY),
      chain: sepolia,
      transport: http(env.SEPOLIA_RPC_URL),
    });
    const tx = await wallet.writeContract({
      address: receiver,
      abi: receiverAbi,
      functionName: "execute",
      args: [epoch, actions.prunes, actions.births, actions.statuses],
    });
    const r = await spub.waitForTransactionReceipt({ hash: tx });
    console.log(`VerdictReceiver.execute ${tx} (${r.status}, gas ${r.gasUsed})`);
    Object.assign(evidence, { sepoliaExecuteTx: tx, sepoliaExecuteGas: r.gasUsed.toString() });
  }
  save();
}
