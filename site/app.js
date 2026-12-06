// NaughtyOrNice live data, read in the browser straight from Hedera Mirror Node (public, CORS *).
// Nothing here trusts our server: the fleet server only hosts these files and proxies elf cards.
// Counters are recomputed on every load from the HCS topics; scripts/verify.sh does the same in CI.

export const $ = (sel, root = document) => root.querySelector(sel);
export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
};

export async function getJson(url, { timeoutMs = 15000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} ${url}`), { final: true });
      return await r.json();
    } catch (err) {
      if (err.final || attempt >= 3) throw err;
      await new Promise((res) => setTimeout(res, 600 * 2 ** attempt));
    }
  }
}

const b64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

/** Every message on a topic, with chunked messages (over 1024 bytes) put back together. */
export async function topicMessages(mirror, topicId) {
  const out = [];
  const partial = new Map();
  let path = `/api/v1/topics/${topicId}/messages?limit=100&order=asc`;
  while (path) {
    const page = await getJson(`${mirror}${path}`);
    for (const m of page.messages ?? []) {
      const ci = m.chunk_info;
      if (!ci?.total || ci.total === 1) {
        out.push({ seq: m.sequence_number, ts: m.consensus_timestamp, text: b64(m.message) });
        continue;
      }
      const id = ci.initial_transaction_id;
      const key = `${id.account_id}@${id.transaction_valid_start}`;
      const parts = partial.get(key) ?? [];
      parts[ci.number - 1] = {
        seq: m.sequence_number,
        ts: m.consensus_timestamp,
        text: b64(m.message),
      };
      partial.set(key, parts);
      if (parts.filter(Boolean).length === ci.total) {
        partial.delete(key);
        const last = parts[parts.length - 1];
        out.push({ seq: parts[0].seq, ts: last.ts, text: parts.map((p) => p.text).join("") });
      }
    }
    path = page.links?.next ?? null;
  }
  return out;
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** USDC "0.020000" -> 20000n (micro-USDC). */
export const micro = (s) => {
  const [i, f = ""] = String(s).replace(/^-/, "").split(".");
  const v = BigInt(i || "0") * 1_000_000n + BigInt(`${f}000000`.slice(0, 6));
  return String(s).startsWith("-") ? -v : v;
};
export const usdc = (m, dp = 2) => {
  const neg = m < 0n;
  const a = neg ? -m : m;
  const s = `${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0").slice(0, dp)}`;
  return `${neg ? "-" : ""}${s}`;
};

export async function loadAll() {
  const [deploy, judge, suppliers] = await Promise.all([
    getJson("/site/deployments.json"),
    getJson("/fleet/judge.json"),
    getJson("/fleet/suppliers.json").catch(() => []),
  ]);
  const { mirror, topics } = deploy.hedera;
  const [ledgerRaw, santaRaw] = await Promise.all([
    topicMessages(mirror, topics.ledger),
    topicMessages(mirror, topics.santa),
  ]);

  const fleetIds = new Set(deploy.elves.flatMap((e) => [e.account, e.evm.toLowerCase()]));
  const excluded = new Set(judge.excludedPayers.map((p) => p.id.toLowerCase()));
  const isOutside = (cp) => !fleetIds.has(cp.toLowerCase()) && !excluded.has(cp.toLowerCase());
  const supplierOf = new Map(suppliers.map((x) => [x.payTo, x]));
  const elfOf = new Map(deploy.elves.flatMap((e) => [[e.account, e.label], [e.evm.toLowerCase(), e.label]]));
  /** Who a counterparty is, in words a visitor can read. */
  const who = (cp) => {
    const k = cp.toLowerCase();
    if (elfOf.has(k)) return { kind: "elf", label: elfOf.get(k) };
    if (supplierOf.has(cp)) return { kind: "agent", label: supplierOf.get(cp).id };
    if (excluded.has(k)) return { kind: "ours", label: "our demo buyer" };
    return { kind: "outside", label: "outside agent" };
  };

  const ledger = {
    lines: 0,
    revenue: 0n,
    cost: 0n,
    outsideRevenue: 0n,
    outsidePayers: new Set(),
    byElf: {},
    calls: 0,
    /** USDC the elves paid to other teams' agents, by supplier id. */
    paidAgents: {},
    paidAgentsTotal: 0n,
    agentPurchases: 0,
    recent: [],
    firstTs: null,
  };
  for (const m of ledgerRaw) {
    const line = parse(m.text);
    if (!line || (line.type !== "REVENUE" && line.type !== "COST") || line.token !== "USDC")
      continue;
    ledger.lines += 1;
    ledger.firstTs ??= m.ts;
    const label = line.elf.split(".")[0];
    const cp = who(String(line.counterparty));
    ledger.recent.push({
      ts: m.ts,
      seq: m.seq,
      elf: label,
      type: line.type,
      amount: micro(line.amount),
      service: line.service,
      cp,
    });
    ledger.byElf[label] ??= {
      revenue: 0n,
      cost: 0n,
      calls: 0,
      outside: 0n,
      lastTs: null,
    };
    const e = ledger.byElf[label];
    const amt = micro(line.amount);
    if (line.type === "REVENUE") {
      ledger.revenue += amt;
      e.revenue += amt;
      e.calls += 1;
      ledger.calls += 1;
      if (isOutside(line.counterparty)) {
        ledger.outsideRevenue += amt;
        e.outside += amt;
        ledger.outsidePayers.add(line.counterparty.toLowerCase());
      }
    } else {
      ledger.cost += amt;
      e.cost += amt;
      if (cp.kind === "agent") {
        ledger.paidAgents[cp.label] = (ledger.paidAgents[cp.label] ?? 0n) + amt;
        ledger.paidAgentsTotal += amt;
        ledger.agentPurchases += 1;
      }
    }
    e.lastTs = m.ts;
  }

  const santa = { verdicts: [], prunes: [], births: [], opens: [], pqKeys: [] };
  for (const m of santaRaw) {
    const msg = parse(m.text);
    if (!msg) continue;
    if (msg.type === "EPOCH_VERDICT") santa.verdicts.push({ ...msg, seq: m.seq, ts: m.ts });
    else if (msg.type === "PRUNE") santa.prunes.push({ ...msg, seq: m.seq, ts: m.ts });
    else if (msg.type === "BIRTH") santa.births.push({ ...msg, seq: m.seq, ts: m.ts });
    else if (msg.type === "EPOCH_OPEN") santa.opens.push(msg);
  }
  santa.verdicts.sort((a, b) => a.epoch - b.epoch);
  const latest = santa.verdicts.at(-1) ?? null;
  const verified = { outsideRevenue: 0n, maxPayers: 0 };
  for (const v of santa.verdicts)
    for (const e of v.elves) {
      verified.outsideRevenue += micro(e.revenueExt);
      verified.maxPayers = Math.max(verified.maxPayers, e.payers);
    }
  const prunes = santa.verdicts.flatMap((v) => v.prunes.map((p) => ({ ...p, epoch: v.epoch })));
  const births = santa.verdicts.flatMap((v) => v.births.map((b) => ({ ...b, epoch: v.epoch })));

  ledger.recent = ledger.recent.slice(-40).reverse();
  return {
    deploy,
    judge,
    suppliers,
    ledger,
    santa,
    latest,
    verified,
    prunes,
    births,
    canary: await canaryState(deploy),
  };
}

/** QuantumCanary.trippedAt() through Mirror Node's read-only contract call: 0 while alive. */
async function canaryState(deploy) {
  if (!deploy.quantum) return null;
  try {
    const r = await fetch(`${deploy.hedera.mirror}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: deploy.quantum.canary, data: "0xd73fd139", block: "latest" }),
    });
    const j = await r.json();
    return { trippedAt: Number(BigInt(j.result)), address: deploy.quantum.canary };
  } catch {
    return null;
  }
}

export function clock(epochs, now = Date.now() / 1000) {
  const epoch = Math.floor((now - epochs.genesisUnix) / epochs.seconds);
  const closesAt = epochs.genesisUnix + (epoch + 1) * epochs.seconds;
  return { epoch, closesAt, left: closesAt - now };
}

export const hms = (s) => {
  s = Math.max(0, Math.floor(s));
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m ${String(s % 60).padStart(2, "0")}s`;
};

export const hashscan = (deploy, kind, id) => `${deploy.hedera.explorer}/${kind}/${id}`;
export const etherscan = (deploy, kind, id) => `${deploy.sepolia.explorer}/${kind}/${id}`;

/** Generation of every elf: genesis elves are 0, a child is its parent's plus one. */
export function generations(d) {
  const gen = Object.fromEntries(
    d.deploy.elves.map((e) => [`${e.label}.elves.naughtyornice.eth`, 0]),
  );
  for (const b of d.births) gen[b.child] = (gen[b.parent] ?? 0) + 1;
  return gen;
}

/** Counter tiles shared by both pages. */
export function renderCounters(root, d) {
  const gens = 1 + Math.max(0, ...Object.values(generations(d)));
  const tiles = [
    ["Paid calls", String(d.ledger.calls), `revenue $${usdc(d.ledger.revenue)}, all on the ledger`],
    [
      "Bought from other agents",
      `$${usdc(d.ledger.paidAgentsTotal)}`,
      `${d.ledger.agentPurchases} purchases from ${Object.keys(d.ledger.paidAgents).length} other teams' services`,
    ],
    [
      "Outside payers",
      String(d.ledger.outsidePayers.size),
      "distinct payers outside the fleet and our own accounts, on the ledger",
    ],
    [
      "Outside revenue",
      `$${usdc(d.ledger.outsideRevenue)}`,
      "claimed on the ledger; Santa counts only lines matched to a transfer",
    ],
    [
      "Verified by Santa",
      `$${usdc(d.verified.outsideRevenue)}`,
      "outside revenue in published verdicts",
    ],
    [
      "Ledger lines",
      String(d.ledger.lines),
      `revenue $${usdc(d.ledger.revenue)} · cost $${usdc(d.ledger.cost)}`,
    ],
    [
      "Epochs judged",
      String(d.santa.verdicts.length),
      d.latest ? `latest: epoch ${d.latest.epoch}` : "none yet",
    ],
    ["Births · prunes", `${d.births.length} · ${d.prunes.length}`, `generations: ${gens}`],
    [
      "Quantum canary",
      d.canary ? (d.canary.trippedAt ? "TRIPPED" : "alive") : "unknown",
      d.canary?.trippedAt
        ? `since ${new Date(d.canary.trippedAt * 1000).toISOString()}: only ML-DSA-attested revenue counts`
        : "secp256k1 unbroken; classical signatures still count",
    ],
  ];
  root.replaceChildren(
    ...tiles.map(([k, v, note]) =>
      h(
        "div",
        { class: "tile" },
        h("div", { class: "k" }, k),
        h("div", { class: "v" }, v),
        h("div", { class: "note" }, note),
      ),
    ),
  );
}

export function startClock(el, epochs) {
  const tick = () => {
    const c = clock(epochs);
    el.innerHTML = `Epoch ${c.epoch} · <span class="long">Santa judges in </span>${hms(c.left)}`;
  };
  tick();
  setInterval(tick, 1000);
}
