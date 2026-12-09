import { type ChildProcess, fork } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ElfName, HederaEntityId } from "@non/shared";
import type { Address } from "viem";
import { z } from "zod";
import { quoteCheckout } from "./uniswap-quote.js";

/**
 * Fleet supervisor: one isolated worker process per elf (PRD § Elf agent spec → runtime rules).
 * Each worker gets only its own key in its environment; no worker can read another elf's key.
 * The supervisor routes /elves/<label>/* to that elf's worker so the fleet can share one host.
 */
export const FleetEntry = z
  .object({
    name: ElfName,
    hederaAccountId: HederaEntityId,
    genome: z.string().min(1).optional(),
    decisionsTopicId: HederaEntityId.optional(),
    /** ERC-8004 agentId the elf minted for itself in the Identity Registry (docs/IDENTITY.md). */
    erc8004AgentId: z.number().int().nonnegative().optional(),
  })
  .strict();
export type FleetEntry = z.infer<typeof FleetEntry>;

/** Settings every worker shares. Anything else in the supervisor's env (other keys!) is withheld. */
const SHARED_ENV = [
  "HEDERA_NETWORK",
  "HEDERA_MIRROR_URL",
  "EPOCH_GENESIS_UNIX",
  "EPOCH_SECONDS",
  "SUPPLIERS_PATH",
  "MODELS_PATH",
  "NON_LEDGER_TOPIC_ID",
  "X402_FACILITATOR_URLS",
  "ELF_EPOCH_INPUT_CAP_USDC",
  "ELF_LOW_BALANCE_USDC",
  "ELF_MAX_PRICE_MULTIPLE",
  "JOURNAL_DIR",
  "ERC8004_IDENTITY_REGISTRY",
  "SEPOLIA_RPC_URL",
  "ELF_CHECKOUT_ADDRESS",
  "SEPOLIA_USDC_ADDRESS",
  "CMC_API_KEY",
  "CMC_DNS_SERVER",
  "PATH",
  "NODE_ENV",
] as const;

export const labelOf = (name: string) => name.split(".")[0] as string;
export const keyVarOf = (label: string) =>
  `ELF_${label.toUpperCase().replace(/-/g, "_")}_PRIVATE_KEY`;

/** Environment for one worker: shared settings plus this elf's identity and key, nothing more. */
export function workerEnv(
  entry: FleetEntry,
  i: number,
  parent: NodeJS.ProcessEnv,
  opts: { basePort: number; publicUrl: string; genomeDir: string },
): Record<string, string> {
  const label = labelOf(entry.name);
  const key = parent[keyVarOf(label)];
  if (!key) throw new Error(`missing ${keyVarOf(label)}`);
  if (!entry.decisionsTopicId)
    throw new Error(`${entry.name} has no decisionsTopicId in the fleet registry`);
  const env: Record<string, string> = {};
  for (const k of SHARED_ENV) if (parent[k] !== undefined) env[k] = parent[k] as string;
  // an elf's ML-DSA seed, if its genome is hybrid, goes to that elf only
  const pqSeed = parent[`ELF_${label.toUpperCase().replace(/-/g, "_")}_PQ_SEED`];
  return {
    ...env,
    ...(pqSeed && { ELF_PQ_SEED: pqSeed }),
    ...(entry.erc8004AgentId !== undefined && {
      ELF_ERC8004_AGENT_ID: String(entry.erc8004AgentId),
    }),
    ELF_NAME: entry.name,
    ELF_ACCOUNT_ID: entry.hederaAccountId,
    ELF_PRIVATE_KEY: key,
    ELF_GENOME_PATH: entry.genome ?? `${opts.genomeDir}/${label}.json`,
    ELF_DECISIONS_TOPIC_ID: entry.decisionsTopicId,
    ELF_BASE_PATH: `/elves/${label}`,
    PORT: String(opts.basePort + i),
    PUBLIC_URL: `${opts.publicUrl}/elves/${label}`,
  };
}

function main() {
  const env = z
    .object({
      PORT: z.coerce.number().int().positive().default(8402),
      FLEET_PATH: z.string().default("fleet/elves.json"),
      GENOME_DIR: z.string().default("fleet/genomes"),
      FLEET_PUBLIC_URL: z.url(),
      WORKER_BASE_PORT: z.coerce.number().int().positive().default(9400),
      SEPOLIA_RPC_URL: z.url().optional(),
      ELF_CHECKOUT_ADDRESS: z.string().optional(),
      ELF_GATE_HOOK_ADDRESS: z.string().optional(),
      SEPOLIA_USDC_ADDRESS: z.string().default("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
      V4_QUOTER_ADDRESS: z.string().default("0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244"),
      UNISWAP_API_KEY: z.string().optional(),
      SITE_DIR: z.string().default("site"),
      JUDGE_CONFIG_PATH: z.string().default("fleet/judge.json"),
    })
    .parse(process.env);
  const site = siteFiles(env.SITE_DIR, {
    "/fleet/judge.json": env.JUDGE_CONFIG_PATH,
    "/fleet/elves.json": env.FLEET_PATH,
    "/fleet/suppliers.json": process.env.SUPPLIERS_PATH ?? "fleet/suppliers.json",
    // what /cmc renders: briefs on live CoinMarketCap data, paid calls and Santa's grades
    "/evidence/cmc/showcase.json": process.env.CMC_SHOWCASE_PATH ?? "evidence/cmc/showcase.json",
  });
  /** GET /checkout/quote?tokenIn=0x…&usdcOut=<atomic>&swapper=0x… (backend-only Trading API). */
  const serveQuote = async (url: string, res: http.ServerResponse) => {
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!env.SEPOLIA_RPC_URL || !env.ELF_CHECKOUT_ADDRESS || !env.ELF_GATE_HOOK_ADDRESS) {
      json(404, { error: "Sepolia checkout is not configured" });
      return;
    }
    const q = new URL(url, "http://fleet.local").searchParams;
    const addr = /^0x[0-9a-fA-F]{40}$/;
    const tokenIn = q.get("tokenIn") ?? "";
    const swapper = q.get("swapper") ?? "0x000000000000000000000000000000000000dEaD";
    const out = q.get("usdcOut") ?? "";
    if (!addr.test(tokenIn) || !addr.test(swapper) || !/^[1-9]\d{0,15}$/.test(out)) {
      json(400, { error: "need tokenIn=0x…, usdcOut=<USDC atomic>, optional swapper=0x…" });
      return;
    }
    try {
      json(
        200,
        await quoteCheckout(
          {
            rpcUrl: env.SEPOLIA_RPC_URL,
            checkout: env.ELF_CHECKOUT_ADDRESS as Address,
            usdc: env.SEPOLIA_USDC_ADDRESS as Address,
            hook: env.ELF_GATE_HOOK_ADDRESS as Address,
            quoter: env.V4_QUOTER_ADDRESS as Address,
            apiKey: env.UNISWAP_API_KEY,
          },
          tokenIn as Address,
          BigInt(out),
          swapper as Address,
        ),
      );
    } catch (err) {
      log("quote.failed", { error: String(err) });
      json(502, { error: "could not quote" });
    }
  };
  const fleet = z.array(FleetEntry).parse(JSON.parse(readFileSync(env.FLEET_PATH, "utf8")));
  const log = (event: string, data: Record<string, unknown>) =>
    console.log(JSON.stringify({ t: new Date().toISOString(), elf: "fleet", event, ...data }));
  const workerScript = fileURLToPath(new URL("./main.js", import.meta.url));

  const workers = new Map<string, { port: number; child: ChildProcess | null; restarts: number }>();
  fleet.forEach((entry, i) => {
    const label = labelOf(entry.name);
    const wenv = workerEnv(entry, i, process.env, {
      basePort: env.WORKER_BASE_PORT,
      publicUrl: env.FLEET_PUBLIC_URL,
      genomeDir: env.GENOME_DIR,
    });
    const w = { port: Number(wenv.PORT), child: null as ChildProcess | null, restarts: 0 };
    workers.set(label, w);
    const start = () => {
      const child = fork(workerScript, [], { env: wenv, stdio: "inherit" });
      w.child = child;
      child.on("exit", (code, signal) => {
        w.child = null;
        if (stopping) return;
        w.restarts += 1;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(w.restarts, 6));
        log("worker.exited", { label, code, signal, restartInMs: delay });
        setTimeout(start, delay);
      });
    };
    start();
  });

  let stopping = false;
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const path = url.split("?")[0] as string;
    const wantsHtml = (req.headers.accept ?? "").includes("text/html");
    const page = path === "/" ? (wantsHtml ? site.get("/") : undefined) : site.get(path);
    if (page && req.method === "GET") {
      res.writeHead(200, {
        "content-type": page.type,
        "cache-control": "public, max-age=60",
        "x-content-type-options": "nosniff",
      });
      res.end(page.body);
      return;
    }
    if (path === "/" || path === "/healthz") {
      const elves = [...workers.entries()].map(([label, w]) => ({
        label,
        up: w.child !== null,
        restarts: w.restarts,
        url: `${env.FLEET_PUBLIC_URL}/elves/${label}`,
      }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ fleet: "naughtyornice", elves }));
      return;
    }
    if (url.startsWith("/checkout/quote")) {
      void serveQuote(url, res);
      return;
    }
    const m = /^\/elves\/([a-z0-9-]+)(?:\/|\?|$)/.exec(url);
    const w = m ? workers.get(m[1] as string) : undefined;
    if (!w) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "no such elf" }));
      return;
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: w.port, method: req.method, path: url, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "elf worker unavailable" }));
    });
    req.pipe(upstream);
  });
  server.listen(env.PORT, () =>
    log("fleet.listening", { port: env.PORT, elves: [...workers.keys()] }),
  );

  const shutdown = () => {
    stopping = true;
    server.close();
    for (const w of workers.values()) w.child?.kill("SIGTERM");
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
};

/**
 * The public site (site/): the files in site/ and site/assets/, read once at start, so no request path ever
 * reaches the filesystem. "/" (for browsers) and "/proof" map to their pages; the judge config and
 * fleet registry are served too, since the pages and any verifier read them.
 */
export function siteFiles(dir: string, extra: Record<string, string>) {
  const files = new Map<string, { type: string; body: Buffer }>();
  const add = (route: string, file: string) => {
    try {
      const ext = file.slice(file.lastIndexOf("."));
      files.set(route, {
        type: TYPES[ext] ?? "application/octet-stream",
        body: readFileSync(file),
      });
    } catch {
      // a missing site file only removes that page
    }
  };
  // every regular file directly in site/ (and site/assets/), listed once at start
  const list = (sub: string) => {
    try {
      return readdirSync(join(dir, sub), { withFileTypes: true })
        .filter((d) => d.isFile() && /^[a-z0-9][a-z0-9._-]*$/i.test(d.name))
        .map((d) => (sub ? `${sub}/${d.name}` : d.name));
    } catch {
      return [];
    }
  };
  for (const f of [...list(""), ...list("assets")]) add(`/site/${f}`, join(dir, f));
  add("/", join(dir, "index.html"));
  add("/proof", join(dir, "proof.html"));
  add("/cmc", join(dir, "cmc.html"));
  for (const [route, file] of Object.entries(extra)) add(route, file);
  return files;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
