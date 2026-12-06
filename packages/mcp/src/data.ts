import {
  type LedgerSource,
  MirrorLedgerSource,
  reconcile,
  SepoliaCheckoutSource,
  type TopicMessage,
} from "@non/indexer";
import { canonicalHash, HEDERA_TESTNET } from "@non/shared";
import {
  type Address,
  createPublicClient,
  defineChain,
  http,
  type PublicClient,
  parseAbi,
} from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { z } from "zod";

/** Public deployment registry, served by the fleet at /site/deployments.json (repo: site/). */
export const Deployments = z.object({
  hedera: z.object({
    mirror: z.url(),
    explorer: z.url(),
    topics: z.object({ ledger: z.string(), santa: z.string() }),
    contracts: z.array(
      z.object({ name: z.string(), id: z.string(), evm: z.string(), what: z.string() }),
    ),
  }),
  sepolia: z.object({
    explorer: z.url(),
    contracts: z.array(z.object({ name: z.string(), evm: z.string(), what: z.string() })),
  }),
  elves: z.array(
    z.object({ label: z.string(), account: z.string(), evm: z.string(), decisions: z.string() }),
  ),
  epochs: z.object({ genesisUnix: z.number(), seconds: z.number() }),
  quantum: z.object({ canary: z.string(), canarySigner: z.string() }).optional(),
});
export type Deployments = z.infer<typeof Deployments>;

export const JudgeConfig = z.object({
  excludedPayers: z.array(z.object({ id: z.string(), what: z.string() })),
  minCapitalUsdc: z.string(),
});
export type JudgeConfig = z.infer<typeof JudgeConfig>;

export interface ElfCard {
  name: string;
  service: string;
  description: string;
  priceUsdc: string;
  endpoint: string;
  network: string;
  payTo: string;
  genomeHash: string;
  mode: string;
  checkout?: { contract: string; asset: string; payTo: string; label: string };
}

export interface DataConfig {
  fleetUrl: string;
  sepoliaRpcUrl: string;
  hederaRpcUrl: string;
  universalResolver: Address;
  santaEpoch?: Address | undefined;
  fetchImpl?: typeof fetch;
}

const ELF_SUFFIX = ".elves.naughtyornice.eth";
const USDC_DP = 6n;
/** Circle's Sepolia USDC (docs/ADDRESSES.md section 12). */
const SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as const;

/** "0.020000" -> 20000n */
export function micro(s: string): bigint {
  const neg = s.startsWith("-");
  const [i = "0", f = ""] = s.replace(/^-/, "").split(".");
  const v = BigInt(i || "0") * 10n ** USDC_DP + BigInt(`${f}000000`.slice(0, 6));
  return neg ? -v : v;
}
export function usdc(m: bigint): string {
  const neg = m < 0n;
  const a = neg ? -m : m;
  return `${neg ? "-" : ""}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0")}`;
}

/** "tinsel", "tinsel.elves.naughtyornice.eth" -> both forms. */
export function elfName(input: string): { label: string; name: string } {
  const label = input.trim().toLowerCase().replace(ELF_SUFFIX, "");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(label)) throw new Error(`not an elf name: ${input}`);
  return { label, name: `${label}${ELF_SUFFIX}` };
}

/**
 * Everything the MCP tools read: the fleet's public files, ENS on Sepolia, HCS through Mirror
 * Node, and SantaEpoch on Hedera. Read-only; nothing here holds a key.
 */
export class NonData {
  private cache = new Map<string, { at: number; value: unknown }>();
  readonly sepolia: PublicClient;
  readonly hedera: PublicClient;
  private readonly fetchImpl: typeof fetch;

  constructor(readonly cfg: DataConfig) {
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.sepolia = createPublicClient({ chain: sepolia, transport: http(cfg.sepoliaRpcUrl) });
    this.hedera = createPublicClient({
      chain: defineChain({
        id: 296,
        name: "Hedera testnet",
        nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
        rpcUrls: { default: { http: [cfg.hederaRpcUrl] } },
      }),
      transport: http(cfg.hederaRpcUrl),
    });
  }

  private async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  async json<T = unknown>(url: string, init?: RequestInit): Promise<T> {
    const r = await this.fetchImpl(url, {
      ...init,
      headers: { accept: "application/json", ...init?.headers },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  deployments(): Promise<Deployments> {
    return this.cached("deployments", 3_600_000, async () =>
      Deployments.parse(await this.json(`${this.cfg.fleetUrl}/site/deployments.json`)),
    );
  }

  judgeConfig(): Promise<JudgeConfig> {
    return this.cached("judge", 3_600_000, async () =>
      JudgeConfig.parse(await this.json(`${this.cfg.fleetUrl}/fleet/judge.json`)),
    );
  }

  async mirror(): Promise<MirrorLedgerSource> {
    return new MirrorLedgerSource((await this.deployments()).hedera.mirror, this.fetchImpl);
  }

  /** The elf's ENS text record, resolved through the UniversalResolver like any ENS client. */
  async ensText(name: string, key: string): Promise<string | null> {
    return this.sepolia.getEnsText({
      name: normalize(name),
      key,
      universalResolverAddress: this.cfg.universalResolver,
    });
  }

  async ensAddress(name: string): Promise<Address | null> {
    return this.sepolia.getEnsAddress({
      name: normalize(name),
      universalResolverAddress: this.cfg.universalResolver,
    });
  }

  /** Find an elf by ENS name: its `agent-endpoint[web]` gives the service URL; the card is one level up. */
  async discover(
    input: string,
  ): Promise<{ label: string; name: string; endpoint: string; cardUrl: string }> {
    const { label, name } = elfName(input);
    let endpoint = await this.ensText(name, "agent-endpoint[web]").catch(() => null);
    let via = "ens";
    if (!endpoint) {
      endpoint = `${this.cfg.fleetUrl}/elves/${label}`;
      via = "fleet";
    }
    const base = endpoint.split("?")[0] as string;
    const cardUrl = via === "ens" ? base.slice(0, base.lastIndexOf("/")) : base;
    return { label, name, endpoint, cardUrl };
  }

  card(cardUrl: string): Promise<ElfCard> {
    return this.cached(`card:${cardUrl}`, 60_000, () => this.json<ElfCard>(cardUrl));
  }

  /** Whole messages on a topic (chunked ones put back together), cached for a minute. */
  messages(topicId: string): Promise<TopicMessage[]> {
    return this.cached(`topic:${topicId}`, 60_000, async () => {
      const out: TopicMessage[] = [];
      for await (const m of (await this.mirror()).wholeMessages(topicId)) out.push(m);
      return out;
    });
  }

  async verdicts(): Promise<
    Array<Record<string, unknown> & { epoch: number; seq: number; body: string }>
  > {
    const d = await this.deployments();
    const out = [];
    for (const m of await this.messages(d.hedera.topics.santa)) {
      try {
        const v = JSON.parse(m.body) as Record<string, unknown>;
        if (v.type === "EPOCH_VERDICT")
          out.push({ ...v, epoch: v.epoch as number, seq: m.sequenceNumber, body: m.body });
      } catch {
        // not JSON: not a verdict
      }
    }
    return out.sort((a, b) => a.epoch - b.epoch);
  }

  /** The verdict hash SantaEpoch stored on-chain for an epoch (zero hash if none). */
  async onChainVerdict(epoch: number): Promise<string | null> {
    if (!this.cfg.santaEpoch) return null;
    const [hash] = await this.hedera.readContract({
      address: this.cfg.santaEpoch,
      abi: parseAbi(["function verdicts(uint256) view returns (bytes32, uint64, bool)"]),
      functionName: "verdicts",
      args: [BigInt(epoch)],
    });
    return hash;
  }

  /** A published verdict with its two integrity checks: HCS hash and SantaEpoch hash agree. */
  async verdict(epoch?: number) {
    const all = await this.verdicts();
    const v = epoch === undefined ? all.at(-1) : all.find((x) => x.epoch === epoch);
    if (!v)
      throw new Error(
        epoch === undefined ? "no verdict published yet" : `no verdict for epoch ${epoch}`,
      );
    const hcsHash = canonicalHash(JSON.parse(v.body) as never);
    const onChain = await this.onChainVerdict(v.epoch).catch(() => null);
    const { body: _body, ...verdict } = v;
    return {
      epoch: v.epoch,
      hcsSequence: v.seq,
      hcsHash,
      santaEpochHash: onChain,
      hashesAgree: onChain === null ? null : onChain.toLowerCase() === hcsHash.toLowerCase(),
      verdict,
      recompute: `pnpm -F @non/judge run-epoch ${v.epoch} --verify (recomputes from the ledger)`,
    };
  }

  /** QuantumCanary.trippedAt() via Mirror Node's read-only contract call (docs/POST_QUANTUM.md). */
  async canary(): Promise<{ address: string; tripped: boolean; trippedAt: number } | null> {
    const d = await this.deployments();
    if (!d.quantum) return null;
    try {
      const j = await this.json<{ result: string }>(`${d.hedera.mirror}/api/v1/contracts/call`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: d.quantum.canary, data: "0xd73fd139", block: "latest" }),
      });
      const trippedAt = Number(BigInt(j.result));
      return { address: d.quantum.canary, tripped: trippedAt > 0, trippedAt };
    } catch {
      return null;
    }
  }

  /** Fleet books from every ledger line, split into outside and builder or fleet traffic. */
  async books() {
    const [d, judge] = await Promise.all([this.deployments(), this.judgeConfig()]);
    const fleetIds = new Set(d.elves.flatMap((e) => [e.account, e.evm.toLowerCase()]));
    const excluded = new Set(judge.excludedPayers.map((p) => p.id.toLowerCase()));
    const byElf: Record<string, { revenue: bigint; cost: bigint; outside: bigint; calls: number }> =
      {};
    let revenue = 0n;
    let cost = 0n;
    let outside = 0n;
    let lines = 0;
    const payers = new Set<string>();
    for (const m of await this.messages(d.hedera.topics.ledger)) {
      let line: Record<string, string>;
      try {
        line = JSON.parse(m.body);
      } catch {
        continue;
      }
      if ((line.type !== "REVENUE" && line.type !== "COST") || line.token !== "USDC") continue;
      lines += 1;
      const label = (line.elf ?? "").split(".")[0] as string;
      byElf[label] ??= { revenue: 0n, cost: 0n, outside: 0n, calls: 0 };
      const e = byElf[label];
      const amt = micro(line.amount ?? "0");
      const cp = (line.counterparty ?? "").toLowerCase();
      if (line.type === "REVENUE") {
        revenue += amt;
        e.revenue += amt;
        e.calls += 1;
        if (!fleetIds.has(cp) && !excluded.has(cp)) {
          outside += amt;
          e.outside += amt;
          payers.add(cp);
        }
      } else {
        cost += amt;
        e.cost += amt;
      }
    }
    const verdicts = await this.verdicts();
    const births = verdicts.flatMap((v) => (v.births as unknown[]) ?? []);
    const prunes = verdicts.flatMap((v) => (v.prunes as unknown[]) ?? []);
    const now = Date.now() / 1000;
    const epoch = Math.floor((now - d.epochs.genesisUnix) / d.epochs.seconds);
    return {
      ledgerTopic: d.hedera.topics.ledger,
      lines,
      revenueUsdc: usdc(revenue),
      costUsdc: usdc(cost),
      outsideRevenueUsdc: usdc(outside),
      outsidePayers: payers.size,
      note: "Outside means not a fleet elf and not a builder account (fleet/judge.json). These are ledger claims; Santa counts only lines matched to a real transfer.",
      epochsJudged: verdicts.length,
      quantumCanary: await this.canary(),
      births: births.length,
      prunes: prunes.length,
      clock: {
        currentEpoch: epoch,
        nextCloseUnix: d.epochs.genesisUnix + (epoch + 1) * d.epochs.seconds,
      },
      byElf: Object.fromEntries(
        Object.entries(byElf).map(([k, v]) => [
          k,
          {
            revenueUsdc: usdc(v.revenue),
            costUsdc: usdc(v.cost),
            outsideUsdc: usdc(v.outside),
            paidCalls: v.calls,
          },
        ]),
      ),
    };
  }

  /** Reconcile one ledger line against the payment it claims (Mirror Node, or Sepolia checkout). */
  async checkLine(seq: number) {
    const d = await this.deployments();
    const mirror = await this.mirror();
    const checkout = d.sepolia.contracts.find((c) => c.name === "ElfCheckout");
    const one: LedgerSource = {
      async *topicMessages(topicId: string) {
        for await (const m of mirror.topicMessages(topicId, seq - 1)) {
          yield m;
          return;
        }
      },
      transactions: (id) => mirror.transactions(id),
      ecdsaSigner: (acct) => mirror.ecdsaSigner(acct),
    };
    const report = await reconcile({
      source: one,
      topicId: d.hedera.topics.ledger,
      network: HEDERA_TESTNET,
      fleet: d.elves.map((e) => ({ name: `${e.label}${ELF_SUFFIX}`, hederaAccountId: e.account })),
      checkouts: checkout
        ? new SepoliaCheckoutSource(this.cfg.sepoliaRpcUrl, checkout.evm as Address, SEPOLIA_USDC)
        : undefined,
    });
    const line = report.results?.[0] ?? null;
    return {
      seq,
      result: line,
      note: "Checks the elf's signature and the payment. Duplicate claims are caught only by a full reconcile (pnpm -F @non/indexer reconcile).",
    };
  }
}
