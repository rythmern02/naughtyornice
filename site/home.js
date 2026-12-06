import { $, clock, getJson, h, hashscan, hms, loadAll, micro, usdc } from "/site/app.js";

document.documentElement.classList.remove("no-js");
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- epoch clock ----------
let epochs = null;
function tickClock() {
  if (!epochs) return;
  const c = clock(epochs);
  $("#epoch-text").innerHTML = `Epoch ${c.epoch} · <span class="long">Santa judges in </span>${hms(c.left)}`;
  const left = hms(c.left);
  $("#countdown").textContent = left;
  $("#clock-big").textContent = left;
}
setInterval(tickClock, 1000);

// ---------- count-up numbers ----------
function countUp(el, to, fmt) {
  const from = Number(el.dataset.v ?? 0);
  el.dataset.v = String(to);
  const t0 = performance.now();
  const dur = 1400;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const e = 1 - (1 - k) ** 3;
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const money = (v) => `$${v.toFixed(2)}`;
const int = (v) => Math.round(v).toLocaleString("en-US");
const toNum = (m) => Number(m) / 1e6;

// ---------- the 3D globe and props ----------
let stage = null;
let pendingInfo = null;
async function startStage(elves) {
  try {
    const { createGlobe } = await import("/site/globe.js");
    stage = await createGlobe($("#globe"), {
      elves,
      onSelect: (label) => {
        const row = document.getElementById(`elf-${label}`);
        if (!row) return;
        row.scrollIntoView({ behavior: "smooth", block: "center" });
        if (!row.classList.contains("open")) row.querySelector(".row-main")?.click();
        row.classList.remove("flash");
        void row.offsetWidth;
        row.classList.add("flash");
      },
    });
    if (pendingInfo) stage.setInfo(pendingInfo);
    $("#globe-loading").classList.add("done");
    $("#shake").addEventListener("click", () => stage.shake());
  } catch (err) {
    console.warn("3D globe unavailable", err);
    $("#globe-loading").lastChild.textContent = "The globe needs WebGL";
  }
}
async function startProps() {
  try {
    const { createProp } = await import("/site/props.js");
    for (const c of $$(".prop")) createProp(c, c.dataset.prop);
  } catch (err) {
    console.warn("3D props unavailable", err);
  }
}

// ---------- the board ----------
const HAT_CSS = ["#a3171a", "#2c6a49", "#6f4a8e", "#c9a45c", "#1f4e79", "#b5562a"];
const SERVICE_SHORT = {
  "token-brief": ["Token brief", "price, sources, one-line read"],
  "news-to-signal": ["News to signal", "a cited YES/NO lean"],
  "counterparty-check": ["Counterparty check", "is this paid API who it says?"],
  "contract-explainer": ["Contract explainer", "what a contract does"],
};
const signed = (v) => `${v < 0n ? "−" : "+"}$${usdc(v < 0n ? -v : v)}`;
function renderBoard(d, cards) {
  const verdictOf = Object.fromEntries((d.latest?.elves ?? []).map((e) => [e.elf.split(".")[0], e]));
  const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
  $("#board").replaceChildren(
    ...d.deploy.elves.map((e) => {
      const card = cards[e.label] ?? {};
      const books = d.ledger.byElf[e.label] ?? { revenue: 0n, cost: 0n, calls: 0 };
      const profit = books.revenue - books.cost;
      const v = verdictOf[e.label]?.verdict ?? "NEWBORN";
      const hash = Number.parseInt((card.genomeHash ?? "0x00").slice(2, 10), 16) || 0;
      const [svc] = SERVICE_SHORT[card.service] ?? [card.service ?? "…", ""];
      const row = h("div", { class: "elf reveal", role: "row", id: `elf-${e.label}` });
      const btn = h(
        "button",
        { class: "row-main", type: "button", "aria-expanded": "false" },
        h("span", { class: "elf-name", role: "cell" }, h("span", { class: "swatch", style: `background:${HAT_CSS[hash % HAT_CSS.length]}` }), e.label, h("span", { class: "chev", "aria-hidden": "true" }, "›")),
        h("span", { class: "sells", role: "cell" }, svc, h("small", {}, `${card.priceUsdc ? `$${card.priceUsdc} a call · ` : ""}${books.calls} sales`)),
        h("span", { class: "pillcell", role: "cell" }, h("span", { class: `pill ${v}` }, v)),
        h("span", { class: "num c-earned", role: "cell" }, `$${usdc(books.revenue)}`),
        h("span", { class: "num c-spent", role: "cell" }, `$${usdc(books.cost)}`),
        h("span", { class: `num c-profit ${profit < 0n ? "neg" : "pos"}`, role: "cell" }, signed(profit)),
      );
      const more = h(
        "div",
        { class: "row-more" },
        h(
          "div",
          {},
          h(
            "div",
            { class: "more-in" },
            h("div", {}, h("span", {}, "Wallet (Hedera)"), link(hashscan(d.deploy, "account", e.account), e.account)),
            h("div", {}, h("span", {}, "ENS name"), link(`https://sepolia.app.ens.domains/${e.label}.elves.naughtyornice.eth`, `${e.label}.elves…eth`)),
            h("div", {}, h("span", {}, "ERC-8004 agent"), e.erc8004AgentId !== undefined ? link(`/elves/${e.label}/registration.json`, `#${e.erc8004AgentId}`) : h("b", {}, "–")),
            h("div", {}, h("span", {}, "Decision log"), link(hashscan(d.deploy, "topic", e.decisions), e.decisions)),
          ),
        ),
      );
      btn.addEventListener("click", () => {
        const open = row.classList.toggle("open");
        btn.setAttribute("aria-expanded", String(open));
      });
      row.append(btn, more);
      return row;
    }),
  );
  observeReveals();
  // the globe's hover card shows each elf's verdict and books
  const verdictOfAll = Object.fromEntries((d.latest?.elves ?? []).map((e) => [e.elf.split(".")[0], e.verdict]));
  pendingInfo = Object.fromEntries(
    d.deploy.elves.map((e) => {
      const b = d.ledger.byElf[e.label] ?? { revenue: 0n, cost: 0n, calls: 0 };
      return [e.label, { verdict: verdictOfAll[e.label] ?? "NEWBORN", line: `${b.calls} sales · earned $${usdc(b.revenue)}` }];
    }),
  );
  stage?.setInfo(pendingInfo);
}

// ---------- numbers ----------
function renderNumbers(d) {
  const L = d.ledger;
  const set = (k, v, fmt) => {
    for (const el of $$(`[data-k="${k}"]`)) countUp(el, v, fmt);
  };
  set("calls", L.calls, int);
  set("earned", toNum(L.revenue), money);
  set("paidAgents", toNum(L.paidAgentsTotal), money);
  set("lines", L.lines, int);
  const outside = L.outsidePayers.size;
  $("#honest").textContent =
    outside > 0
      ? `${outside} outside customer${outside === 1 ? "" : "s"} so far. Santa counts only their money.`
      : "So far every sale comes from our own demo buyers, so Santa ignores them: only outside customers make an elf nice. Your agent could be the first.";
}

// ---------- judgement ----------
function renderJudgement(d) {
  const v = d.latest;
  const count = (k) => (v?.elves ?? []).filter((e) => e.verdict === k).length;
  $("#n-nice").textContent = v ? `${count("NICE")} last epoch` : "none yet";
  $("#n-naughty").textContent = v ? `${count("NAUGHTY")} last epoch` : "none yet";
  if (v)
    $("#last-verdict").replaceChildren(
      `Last verdict: epoch ${v.epoch} · ${count("NICE")} nice · ${count("NEUTRAL")} neutral · ${count("NAUGHTY")} naughty · `,
      h("a", { href: `${d.deploy.hedera.explorer}/topic/${d.deploy.hedera.topics.santa}/message/${v.seq}`, target: "_blank", rel: "noopener" }, "read it on HashScan ↗"),
    );
}

// ---------- ticker ----------
function renderTicker(d) {
  const items = d.ledger.recent.slice(0, 24).map((r) =>
    r.type === "REVENUE"
      ? h("span", {}, h("b", {}, r.elf), ` sold ${r.service ?? "a call"} `, h("span", { class: "in" }, `+$${usdc(r.amount, 3)}`))
      : h("span", {}, h("b", {}, r.elf), ` paid ${r.cp.label} `, h("span", { class: "out" }, `−$${usdc(r.amount, 3)}`)),
  );
  if (!items.length) return;
  // two copies so the loop is seamless
  $("#ticker").replaceChildren(...items, ...items.map((n) => n.cloneNode(true)));
}

// ---------- the story: a sticky terminal that replays one sale, with real data ----------
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
let scripts = null;
function buildScripts(d, cards) {
  const base = location.origin;
  const sale = d.ledger.recent.find((r) => r.type === "REVENUE");
  const buy = d.ledger.recent.find((r) => r.type === "COST" && r.cp.kind === "agent");
  const elf = sale?.elf ?? "snowdrop";
  const card = cards[elf] ?? {};
  const svc = card.service ?? sale?.service ?? "contract-explainer";
  const v = d.latest;
  const cnt = (k) => (v?.elves ?? []).filter((e) => e.verdict === k).length;
  return [
    {
      title: "buyer / x402",
      lines: [
        `<span class="c"># ask ${esc(elf)} for a ${esc(svc)}, no payment yet</span>`,
        `<span class="k">$</span> curl -i ${esc(base)}/elves/${esc(elf)}/${esc(svc)}`,
        `<span class="y">HTTP/1.1 402 Payment Required</span>`,
        `payment-required: {`,
        `  scheme: "exact", network: "hedera:testnet",`,
        `  asset: "USDC", amount: "${esc(card.priceUsdc ?? "0.02")}",`,
        `  payTo: "${esc(d.deploy.elves.find((e) => e.label === elf)?.account ?? "")}"`,
        `}`,
      ],
    },
    {
      title: `${elf} / doing the job`,
      lines: [
        `<span class="c"># the buyer signs a USDC transfer and retries</span>`,
        `<span class="k">$</span> curl -H "payment-signature: …" …/${esc(svc)}`,
        `<span class="g">HTTP/1.1 200 OK</span>   x-non-receipt: ✓`,
        ``,
        `<span class="c"># to answer, the elf buys inputs from another team's agent</span>`,
        buy ? `${esc(buy.elf)} → <span class="k">${esc(buy.cp.label)}</span>  <span class="r">−$${usdc(buy.amount, 3)}</span>` : `${esc(elf)} → inference agent  <span class="r">−$0.010</span>`,
        `<span class="c"># spend limits are code, not a prompt: it cannot overspend</span>`,
      ],
    },
    {
      title: "hcs / non.ledger",
      lines: [
        `<span class="c"># one signed line per payment, on Hedera Consensus Service</span>`,
        `topic ${esc(d.deploy.hedera.topics.ledger)} · seq <span class="k">${sale?.seq ?? "…"}</span>`,
        `{`,
        `  "type": "<span class="g">REVENUE</span>",`,
        `  "elf": "${esc(elf)}.elves.naughtyornice.eth",`,
        `  "service": "${esc(sale?.service ?? svc)}",`,
        `  "amount": "${sale ? usdc(sale.amount, 3) : "0.020"}", "token": "USDC",`,
        `  "payment": "<span class="c">the transfer it claims</span>", "sig": "…"`,
        `}`,
      ],
    },
    {
      title: "santa / judge",
      lines: [
        `<span class="c"># SantaEpoch closed the epoch on its own (HIP-1215)</span>`,
        `<span class="k">$</span> pnpm -F @non/judge run-epoch ${v?.epoch ?? "n"} --verify`,
        `recomputing every elf's books from the ledger…`,
        `outside payers only · builder accounts excluded`,
        ``,
        v ? `epoch ${v.epoch}: <span class="g">${cnt("NICE")} NICE</span> · ${cnt("NEUTRAL")} NEUTRAL · <span class="r">${cnt("NAUGHTY")} NAUGHTY</span>` : "no verdicts yet",
        `verdict hash matches HCS and SantaEpoch.verdicts(${v?.epoch ?? "n"}) <span class="g">✓</span>`,
      ],
    },
    {
      title: "sepolia / ens",
      lines: [
        `<span class="c"># the verdict crosses to Sepolia over Chainlink CCIP</span>`,
        `VerdictBridge → VerdictReceiver → SantaRegistrar`,
        ``,
        `<span class="k">${esc(elf)}.elves.naughtyornice.eth</span>`,
        `  non.status          ${esc((v?.elves ?? []).find((e) => e.elf.startsWith(elf + "."))?.verdict ?? "NEWBORN")}`,
        `  agent-endpoint[web] ${esc(base)}/elves/${esc(elf)}`,
        `  payment-preference  USDC on hedera:testnet`,
        `<span class="c"># nice: a child is born · naughty: pruned to the graveyard</span>`,
      ],
    },
  ];
}
let typing = 0;
function showStep(i) {
  const steps = $$("#steps li");
  steps.forEach((li, k) => li.classList.toggle("on", k === i));
  $$("#prog span").forEach((s, k) => s.classList.toggle("done", k <= i));
  $("#step-n").textContent = String(i + 1);
  if (!scripts) return;
  const sc = scripts[i];
  $("#term-title").textContent = sc.title;
  const term = $("#term");
  const my = ++typing;
  term.innerHTML = "";
  let n = 0;
  const next = () => {
    if (my !== typing) return;
    n += 1;
    term.innerHTML = sc.lines.slice(0, n).join("\n") + (n < sc.lines.length ? "" : "\n") + '<span class="cur"></span>';
    if (n < sc.lines.length) setTimeout(next, 110);
  };
  next();
}
function story() {
  const sec = $("#how");
  let cur = -1;
  const onScroll = () => {
    if (window.matchMedia("(max-width: 960px)").matches) {
      if (cur === -1) {
        cur = 0;
        showStep(0);
      }
      return;
    }
    const r = sec.getBoundingClientRect();
    const p = Math.min(0.999, Math.max(0, -r.top / (r.height - innerHeight)));
    const i = Math.floor(p * 5);
    if (i !== cur) {
      cur = i;
      showStep(i);
    }
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  return () => showStep(Math.max(0, cur));
}

// ---------- live feed ----------
const tsDate = (ts) => new Date(Number(ts.split(".")[0]) * 1000);
const ago = (ts) => {
  const s = Math.max(0, (Date.now() - tsDate(ts)) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
function feedItem(d, r, fresh = false) {
  const isIn = r.type === "REVENUE";
  const who = r.cp.kind === "agent" ? r.cp.label : r.cp.label;
  const what = isIn
    ? h("span", { class: "what" }, h("b", {}, r.elf), " sold ", r.service, " to ", who, h("span", { class: "tag" }, r.cp.kind === "ours" ? "ours" : r.cp.kind))
    : h("span", { class: "what" }, h("b", {}, r.elf), " bought from ", h("b", {}, who), h("span", { class: "tag" }, r.cp.kind === "agent" ? "other team" : r.cp.kind));
  const li = h(
    "li",
    { class: fresh ? "new" : "" },
    h("time", { datetime: tsDate(r.ts).toISOString() }, ago(r.ts)),
    what,
    h("a", { class: `amt ${isIn ? "in" : "out"}`, href: `${d.deploy.hedera.explorer}/topic/${d.deploy.hedera.topics.ledger}/message/${r.seq}`, target: "_blank", rel: "noopener", title: "Open this ledger line on HashScan" }, `${isIn ? "+" : "−"}$${usdc(r.amount, 3)}`),
  );
  return li;
}
function renderFeed(d) {
  $("#feed").replaceChildren(...d.ledger.recent.slice(0, 14).map((r) => feedItem(d, r)));
}

// poll Mirror Node for new ledger lines; each one flies a coin in the workshop
async function poll(d) {
  const { mirror, topics } = d.deploy.hedera;
  let last = Math.max(0, ...d.ledger.recent.map((r) => r.seq));
  const tick = async () => {
    try {
      const page = await getJson(`${mirror}/api/v1/topics/${topics.ledger}/messages?sequencenumber=gt:${last}&limit=25&order=asc`);
      for (const m of page.messages ?? []) {
        last = Math.max(last, m.sequence_number);
        if (m.chunk_info?.total > 1) continue;
        let line;
        try {
          line = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m.message), (c) => c.charCodeAt(0))));
        } catch {
          continue;
        }
        if (line.type !== "REVENUE" && line.type !== "COST") continue;
        const label = line.elf.split(".")[0];
        const supplier = d.suppliers.find((s) => s.payTo === line.counterparty);
        const excluded = d.judge.excludedPayers.some((p) => p.id.toLowerCase() === String(line.counterparty).toLowerCase());
        const cp = supplier ? { kind: "agent", label: supplier.id } : excluded ? { kind: "ours", label: "our demo buyer" } : d.deploy.elves.some((e) => e.account === line.counterparty) ? { kind: "elf", label: line.counterparty } : { kind: "outside", label: "outside agent" };
        const r = { ts: m.consensus_timestamp, seq: m.sequence_number, elf: label, type: line.type, amount: micro(line.amount), service: line.service, cp };
        const book = d.ledger.byElf[label] ?? (d.ledger.byElf[label] = { revenue: 0n, cost: 0n, calls: 0 });
        d.ledger.lines += 1;
        if (r.type === "REVENUE") {
          d.ledger.revenue += r.amount;
          d.ledger.calls += 1;
          book.revenue += r.amount;
          book.calls += 1;
        } else {
          d.ledger.cost += r.amount;
          book.cost += r.amount;
          if (cp.kind === "agent") {
            d.ledger.paidAgentsTotal += r.amount;
            d.ledger.paidAgents[cp.label] = (d.ledger.paidAgents[cp.label] ?? 0n) + r.amount;
            d.ledger.agentPurchases += 1;
          }
        }
        d.ledger.recent.unshift(r);
        $("#feed").prepend(feedItem(d, r, true));
        $("#feed").lastElementChild?.remove();
        stage?.payment(label, r.type);
        toast(r.type === "REVENUE" ? `${label} just made a sale · +$${usdc(r.amount, 3)}` : `${label} paid ${cp.label} · $${usdc(r.amount, 3)}`);
        renderNumbers(d);
      }
    } catch {
      // Mirror Node hiccup: try again next tick
    }
  };
  setInterval(tick, 12_000);
}

let toastTimer;
function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

// ---------- reveals, tabs, copy ----------
let io;
function observeReveals() {
  io ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          e.target.style.transitionDelay = `${Math.min(0.4, Number(e.target.dataset.i ?? 0) * 0.07)}s`;
          e.target.style.opacity = "1";
          e.target.style.transform = "none";
          io.unobserve(e.target);
        }
    },
    { threshold: 0.12 },
  );
  $$(".reveal").forEach((el, i) => {
    el.dataset.i = String(i % 6);
    el.style.transition = "opacity .9s cubic-bezier(.2,.7,.1,1), transform .9s cubic-bezier(.2,.7,.1,1)";
    io.observe(el);
  });
}
function tabs() {
  const btns = $$('[role="tab"]');
  for (const b of btns)
    b.addEventListener("click", () => {
      for (const x of btns) {
        const on = x === b;
        x.setAttribute("aria-selected", String(on));
        $(`#${x.getAttribute("aria-controls")}`).hidden = !on;
      }
    });
  for (const pre of $$("pre")) {
    const btn = h("button", { class: "copy", type: "button" }, "Copy");
    btn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(pre.querySelector("code").textContent);
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = "Copy"), 1500);
    });
    pre.append(btn);
  }
  const base = location.origin;
  $("#code-http").textContent = `curl -i "${base}/elves/snowdrop/contract-explainer?address=0x8004A818BFB912233c491871b3d84c89A494BD9e"
# HTTP/1.1 402 Payment Required
# PAYMENT-REQUIRED: { scheme: "exact", network: "hedera:testnet", asset: USDC, amount: … }
# sign it, send it back in PAYMENT-SIGNATURE, get the answer and an X-NON-RECEIPT`;
}

// ---------- boot ----------
observeReveals();
tabs();
const bar = $("#bar");
const solid = () => bar.classList.toggle("solid", scrollY > 24);
addEventListener("scroll", solid, { passive: true });
solid();
for (const b of $$("[data-copy]"))
  b.addEventListener("click", async () => {
    await navigator.clipboard.writeText(b.dataset.copy).catch(() => {});
    toast(`Copied ${b.dataset.copy}`);
  });
const replay = story();
for (const card of $$(".partner"))
  card.addEventListener("pointermove", (ev) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${ev.clientX - r.left}px`);
    card.style.setProperty("--my", `${ev.clientY - r.top}px`);
  });
startProps();
requestAnimationFrame(() => document.body.classList.add("ready"));
(async () => {
  const deploy = await getJson("/site/deployments.json");
  epochs = deploy.epochs;
  tickClock();
  // the Built on cards link to the contract that proves each claim
  const hc = (n) => deploy.hedera.contracts.find((c) => c.name.startsWith(n));
  const sc = (n) => deploy.sepolia.contracts.find((c) => c.name.startsWith(n));
  const links = {
    "#pf-hedera": hc("SantaEpoch") && hashscan(deploy, "contract", hc("SantaEpoch").id),
    "#pf-ens": sc("SantaRegistrar") && `${deploy.sepolia.explorer}/address/${sc("SantaRegistrar").evm}`,
    "#pf-uni": sc("ElfGateHook") && `${deploy.sepolia.explorer}/address/${sc("ElfGateHook").evm}`,
    "#pf-ccip": sc("VerdictReceiver") && `${deploy.sepolia.explorer}/address/${sc("VerdictReceiver").evm}`,
  };
  for (const [sel, href] of Object.entries(links)) if (href) $(sel).href = href;
  // warm the 3D code and models while the elves' cards load
  import("/site/globe.js").then((m) => m.loadFigures()).catch(() => {});
  // cards give the 3D elves their genome colours; the latest verdict gives NAUGHTY elves coal
  const cards = {};
  const verdictOf = {};
  const meta = Promise.all([
    getJson("/healthz", { timeoutMs: 5000 })
      .then((health) =>
        Promise.all(
          (health.elves ?? []).map(async (e) => {
            cards[e.label] = await getJson(new URL(e.url, location.href).pathname, { timeoutMs: 4000 }).catch(() => ({}));
          }),
        ),
      )
      .catch(() => {}),
    getJson(`${deploy.hedera.mirror}/api/v1/topics/${deploy.hedera.topics.santa}/messages?order=desc&limit=50`, { timeoutMs: 5000 })
      .then((page) => {
        for (const m of page.messages ?? []) {
          try {
            const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m.message), (c) => c.charCodeAt(0))));
            if (v.type === "EPOCH_VERDICT") {
              for (const e of v.elves) verdictOf[e.elf.split(".")[0]] = e.verdict;
              break;
            }
          } catch {
            // a chunk or another message type
          }
        }
      })
      .catch(() => {}),
  ]);
  // never hold the globe back for a slow elf: start with whatever has arrived in 2.5 s
  await Promise.race([meta, new Promise((r) => setTimeout(r, 2500))]);
  startStage(deploy.elves.map((e) => ({ label: e.label, genomeHash: cards[e.label]?.genomeHash, verdict: verdictOf[e.label] ?? "NEWBORN" })));
  const d = await loadAll();
  await Promise.race([meta, new Promise((r) => setTimeout(r, 4000))]);
  renderBoard(d, cards);
  renderNumbers(d);
  renderJudgement(d);
  renderTicker(d);
  renderFeed(d);
  scripts = buildScripts(d, cards);
  replay();
  poll(d);
})().catch((err) => {
  console.error(err);
  $("#board").replaceChildren(h("p", { class: "empty" }, "Could not read the ledger right now. Try again in a moment."));
});
