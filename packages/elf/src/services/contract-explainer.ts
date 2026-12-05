import { toFunctionSelector } from "viem";
import { z } from "zod";
import type { PlannedInput, ServiceDef } from "./types.js";

/**
 * Contract explainer (PRD § Elf agent spec): plain-English summary of what a Hedera testnet
 * contract does and its risks. Facts come from Mirror Node (bytecode, admin key, proxy slot) and
 * Sourcify (verified ABI, free); inference is the one input the elf buys.
 */
export const ContractInput = z.object({
  address: z.union([z.string().regex(/^0\.0\.\d{1,12}$/), z.string().regex(/^0x[0-9a-fA-F]{40}$/)]),
});
export type ContractInput = z.infer<typeof ContractInput>;

const MirrorContract = z.object({
  contract_id: z.string(),
  evm_address: z.string(),
  created_timestamp: z.string().nullable(),
  deleted: z.boolean(),
  admin_key: z.object({ _type: z.string() }).nullable(),
  runtime_bytecode: z.string().nullable(),
});
const MirrorState = z.object({ state: z.array(z.object({ slot: z.string(), value: z.string() })) });
const SourcifyAbi = z.object({
  match: z.string().nullable(),
  abi: z
    .array(
      z
        .object({
          type: z.string(),
          name: z.string().optional(),
          inputs: z.array(z.object({ type: z.string() }).loose()).optional(),
          stateMutability: z.string().optional(),
        })
        .loose(),
    )
    .nullable()
    .optional(),
});

/** keccak256("eip1967.proxy.implementation") - 1 (EIP-1967). */
export const EIP1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

export interface BytecodeFacts {
  sizeBytes: number;
  selectors: string[];
  hasSelfdestruct: boolean;
  hasDelegatecall: boolean;
  hasCallcode: boolean;
  hasCreate2: boolean;
}

/**
 * Walk runtime bytecode opcode by opcode (skipping PUSH immediates, so data bytes are never read as
 * opcodes). Selectors are PUSH4 immediates, the usual dispatcher pattern; it is a heuristic list.
 */
export function analyseBytecode(hex: string): BytecodeFacts {
  const code = Buffer.from(hex.replace(/^0x/, ""), "hex");
  const selectors = new Set<string>();
  const f = {
    hasSelfdestruct: false,
    hasDelegatecall: false,
    hasCallcode: false,
    hasCreate2: false,
  };
  for (let i = 0; i < code.length; i++) {
    const op = code[i] as number;
    if (op >= 0x60 && op <= 0x7f) {
      const n = op - 0x5f;
      if (n === 4 && i + 4 < code.length)
        selectors.add(`0x${code.subarray(i + 1, i + 5).toString("hex")}`);
      i += n;
      continue;
    }
    if (op === 0xfe) break; // INVALID marks the start of the metadata trailer in solc output
    if (op === 0xff) f.hasSelfdestruct = true;
    if (op === 0xf4) f.hasDelegatecall = true;
    if (op === 0xf2) f.hasCallcode = true;
    if (op === 0xf5) f.hasCreate2 = true;
  }
  const filtered = [...selectors]
    .filter((s) => s !== "0xffffffff" && s !== "0x00000000")
    .slice(0, 64);
  return { sizeBytes: code.length, selectors: filtered, ...f };
}

export function contractRiskFlags(x: {
  bytecode: BytecodeFacts;
  adminKey: boolean;
  proxyImplementation: string | null;
  verified: boolean;
  functions: string[];
}): string[] {
  const flags: string[] = [];
  if (x.adminKey) flags.push("HEDERA_ADMIN_KEY");
  if (x.proxyImplementation) flags.push("EIP1967_PROXY");
  if (x.bytecode.hasSelfdestruct) flags.push("SELFDESTRUCT");
  if (x.bytecode.hasDelegatecall && !x.proxyImplementation) flags.push("DELEGATECALL");
  if (!x.verified) flags.push("UNVERIFIED_SOURCE");
  const names = x.functions.map((f) => f.split("(")[0]?.toLowerCase() ?? "");
  if (names.some((n) => n === "mint")) flags.push("MINT_FUNCTION");
  if (names.some((n) => n === "pause")) flags.push("PAUSABLE");
  if (names.some((n) => n === "upgradeto" || n === "upgradetoandcall")) flags.push("UPGRADEABLE");
  if (names.some((n) => n === "transferownership" || n === "grantrole"))
    flags.push("PRIVILEGED_ROLES");
  return flags;
}

export const contractExplainerService: ServiceDef<ContractInput> = {
  name: "contract-explainer",
  path: "/contract-explainer",
  usage: "?address=<0.0.N|0x…> (Hedera testnet)",
  description:
    "Contract explainer: what a Hedera testnet contract does and its risks, in plain English",
  parseInput(req) {
    const r = ContractInput.safeParse({ address: req.query.address });
    return r.success
      ? { ok: true, input: r.data }
      : { ok: false, error: "address must be a Hedera contract id 0.0.N or a 0x EVM address" };
  },
  plan(_input, env) {
    const p: PlannedInput[] = [];
    if (env.inference) p.push({ supplier: env.inference, category: "inference", optional: false });
    return p;
  },
  async run(input, job) {
    const notes: string[] = [];
    const c = await job.mirror.get(`/api/v1/contracts/${input.address}`, MirrorContract);
    if (!c.runtime_bytecode || c.runtime_bytecode === "0x")
      throw new UnknownContract(input.address);
    const bytecode = analyseBytecode(c.runtime_bytecode);

    let proxyImplementation: string | null = null;
    try {
      const s = await job.mirror.get(
        `/api/v1/contracts/${c.contract_id}/state?slot=${EIP1967_IMPL_SLOT}`,
        MirrorState,
      );
      const v = s.state[0]?.value;
      if (v && BigInt(v) !== 0n) proxyImplementation = `0x${v.slice(-40)}`;
    } catch {
      notes.push("proxy slot not readable");
    }

    let verified = false;
    let functions: string[] = [];
    try {
      const r = await job.fetch(
        `https://sourcify.dev/server/v2/contract/296/${c.evm_address}?fields=abi`,
        {
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (r.ok) {
        const s = SourcifyAbi.parse(await r.json());
        if (s.match && s.abi) {
          verified = true;
          functions = s.abi
            .filter((e) => e.type === "function" && e.name)
            .map((e) => `${e.name}(${(e.inputs ?? []).map((i) => i.type).join(",")})`)
            .slice(0, 64);
        }
      }
    } catch {
      notes.push("Sourcify unavailable");
    }
    const known = new Set(functions.map((f) => toFunctionSelector(f)));
    const unnamed = bytecode.selectors.filter((s) => !known.has(s as `0x${string}`));

    const flags = contractRiskFlags({
      bytecode,
      adminKey: c.admin_key !== null,
      proxyImplementation,
      verified,
      functions,
    });
    const facts = {
      contractId: c.contract_id,
      evmAddress: c.evm_address,
      createdAt: c.created_timestamp
        ? new Date(Number(c.created_timestamp.split(".")[0]) * 1000).toISOString()
        : null,
      deleted: c.deleted,
      verifiedSource: verified,
      functions,
      unnamedSelectors: unnamed.slice(0, 24),
      proxyImplementation,
      bytecode,
      riskFlags: flags,
    };
    const r = await job.infer(
      "Explain to a trading agent, in 4 plain sentences, what this contract most likely does and its main risks. Use only the JSON facts; say when something is unknown. No advice.",
      JSON.stringify({
        functions: functions.length ? functions : facts.unnamedSelectors,
        riskFlags: flags,
        verifiedSource: verified,
        proxyImplementation,
      }),
      { optional: false, maxTokens: 320 },
    );
    return {
      explainer: {
        address: input.address,
        asOf: job.now.toISOString(),
        summary: r?.text ?? null,
        facts,
        notes,
      },
    };
  },
};

export class UnknownContract extends Error {
  constructor(address: string) {
    super(`no contract bytecode at ${address}`);
  }
}
