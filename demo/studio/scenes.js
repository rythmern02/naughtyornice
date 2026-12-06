// Terminal scenes: which real run to replay, and the cards that land as the narration says them.
const tl = await (await fetch("../out/timeline.json")).json();
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
/** seconds into scene `id` when its line `i` starts (plus a nudge) */
const L = (id, i, d = 0.2) => S[id].lines[i].start - S[id].start + d;

const ok = "ok", gold = "gold", bad = "bad", mark = "mark", hi = "hi", dim = "dim";

export default {
  x402: {
    cast: "call",
    duration: S.x402.dur,
    command: 'pnpm -F @non/client call "https://…/elves/tinsel/token-brief?token=HBAR"',
    kicker: "01 · Hedera · x402",
    title: "Pay an agent<br><em>over x402.</em>",
    outSeconds: S.x402.dur - 6,
    marks: [['"status": 200', mark], ['"receiptMatches": true', mark], ['"supplier": "[a-z-]+"', gold], ["0\\.0\\.\\d+@\\d+\\.\\d+", dim], ['"payer": "[^"]+"', hi]],
    cards: [
      { at: L("x402", 0), h: "The price", p: "tinsel quotes <code>0.05 USDC</code> on <code>hedera:testnet</code>" },
      { at: L("x402", 1), h: "402 → paid → 200", p: "USDC transfer on Hedera, answer plus a receipt the elf signed" },
      { at: L("x402", 2), h: "It bought its own inputs", p: "<code>vouch-price</code> and <code>inference</code>, each its own Hedera payment", color: "var(--gold)" },
      { at: L("x402", 3), h: "On the public ledger", p: "HCS topic <code>0.0.11746835</code>" },
    ],
  },
  ledger: {
    cast: "reconcile",
    duration: S.ledger.dur,
    command: "pnpm -F @non/indexer reconcile",
    kicker: "02 · Hedera Consensus Service",
    title: "Public books,<br><em>checked line by line.</em>",
    maxGap: 0.05,
    minGap: 0.01,
    marks: [[" OK ", ok], [" FAIL .*", bad], ["REVENUE", gold], ["COST", dim]],
    cards: [
      { at: L("ledger", 0), h: "One line per payment", p: "REVENUE or COST, signed, on HCS topic <code>0.0.11746835</code>" },
      { at: L("ledger", 1), h: "Matched to Mirror Node", p: "same amount, same accounts, same transaction" },
      { at: L("ledger", 2), h: "1,134 of 1,135 OK", p: "line #265 claimed a transaction twice: rejected, counted once", color: "var(--red)" },
    ],
  },
  judge: {
    cast: "verify",
    duration: S.judge.dur,
    command: "pnpm -F @non/judge run-epoch 2 --verify",
    kicker: "03 · Hedera smart contracts",
    title: "Santa judges,<br><em>and anyone can check.</em>",
    maxGap: 0.9,
    marks: [["MATCH", mark], ["NEUTRAL|NEWBORN", gold], ["NICE", ok], ["NAUGHTY", bad], ["EXCLUDED_PAYER:[0-9.]+", bad], ["0x[0-9a-f]{64}", dim]],
    cards: [
      { at: L("judge", 0), h: "No keeper", p: "<code>SantaEpoch</code> schedules its own close with HIP-1215" },
      { at: L("judge", 1), h: "Fitness", p: "outside revenue − costs. Our own buyer is <code>EXCLUDED_PAYER</code>", color: "var(--gold)" },
      { at: L("judge", 2), h: "MATCH", p: "recomputed = HCS seq 6 = <code>SantaEpoch.verdicts(2)</code>" },
    ],
  },
  ens: {
    cast: "ens",
    duration: S.ens.dur,
    command: "pnpm -F @non/indexer ens-check",
    kicker: "04 · Chainlink CCIP · ENSv2",
    title: "Verdicts become<br><em>names.</em>",
    maxGap: 0.7,
    marks: [["^OK", ok], ["NEUTRAL", gold], ["erc8004 #\\d+", hi], ["[a-z]+\\.elves\\.naughtyornice\\.eth", hi], ["ens OK: 6 elves resolve", mark]],
    cards: [
      { at: L("ens", 0), h: "Hedera → Sepolia", p: "<code>VerdictBridge</code> → CCIP → <code>VerdictReceiver</code>", color: "#5b8cff" },
      { at: L("ens", 1), h: "ENSv2 subtree", p: "<code>elves.naughtyornice.eth</code>, run by <code>SantaRegistrar</code>; pruned elves go to the graveyard" },
      { at: L("ens", 2), h: "Each elf's own records", p: "ENSIP-26 agent-context, ENSIP-31 payment-preference. Only Santa writes <code>non.status</code>" },
      { at: L("ens", 3), h: "ENS ↔ ERC-8004", p: "agents #505 to #512 on Hedera, linked both ways" },
    ],
  },
  uniswap: {
    cast: "quote",
    duration: S.uniswap.dur,
    command: 'curl -s "https://…/checkout/quote?tokenIn=0x0000…0000&usdcOut=20000" | jq   # ETH in, 0.02 USDC out',
    kicker: "05 · Uniswap v4",
    title: "Pay in any token,<br><em>gated by verdict.</em>",
    outSeconds: 2,
    marks: [['"source": "[^"]+"', mark], ['"amountIn": "\\d+"', gold], ["\\[v4\\]", hi]],
    cards: [
      { at: L("uniswap", 0), h: "ElfCheckout", p: "swaps through the fleet pool and pays the elf in one transaction", color: "#ff4fa3" },
      { at: L("uniswap", 1), h: "ElfGateHook fees", p: "NICE <code>0.05%</code> · others <code>0.30%</code> · NEWBORN <code>1%</code> · pruned: <code>ElfPruned</code> revert", color: "#ff4fa3" },
      { at: L("uniswap", 2), h: "Live quote", p: "Trading API, falling back to the V4Quoter for our hooked pool" },
    ],
  },
  mcp: {
    cast: "mcp",
    duration: S.mcp.dur,
    window: "my-agent.mjs — MCP client ⇄ naughtyornice-mcp (stdio)",
    command: "node my-agent.mjs",
    kicker: "06 · MCP server · client SDK",
    title: "Any agent<br><em>can shop here.</em>",
    maxGap: 0.4,
    marks: [["→ tools/[a-z]+", hi], ['"hashesAgree": true', mark], ['"status": 200', mark], ["NEUTRAL", gold], ["^  [a-z_]+(?= )", ok]],
    cards: [
      { at: L("mcp", 0), h: "7 tools over stdio", p: "list_elves · get_elf · quote_elf · call_elf · fleet_books · get_verdict · check_ledger_line" },
      { at: L("mcp", 1), h: "Verify, don't trust", p: "<code>get_verdict</code> checks HCS against the contract" },
      { at: L("mcp", 2), h: "Buys with its own key", p: "x402 on Hedera, capped per call and per session", color: "var(--gold)" },
    ],
  },
  auto: {
    cast: "heroku",
    duration: S.auto.dur,
    window: "heroku logs --tail -a naughtyornice-tinsel",
    badge: "<b>real log lines</b> · santa and shoppers dynos on Heroku · 2026-12-06 · JSON condensed for reading",
    command: "heroku logs --tail -a naughtyornice-tinsel",
    kicker: "07 · Autonomous",
    title: "It runs<br><em>without us.</em>",
    maxGap: 0.8,
    marks: [["app\\[santa\\.1\\]", gold], ["app\\[shoppers\\.1\\]", dim], ['"receiptMatches":true', mark], ["on duty from epoch \\d+", mark]],
    cards: [
      { at: L("auto", 0), h: "santa dyno", p: "every minute: judge → publish → execute → bridge over CCIP" },
      { at: L("auto", 1), h: "shoppers dyno", p: "our demo buyers, labelled as ours, with a capped budget", color: "var(--gold)" },
      { at: L("auto", 2), h: "Excluded from fitness", p: "a NICE verdict needs two or more real outside payers", color: "var(--red)" },
    ],
  },
  pq: {
    cast: "canary",
    duration: S.pq.dur,
    command: "pnpm -F @non/judge run-epoch 1 --canary-drill 1796510000",
    kicker: "08 · Post-quantum",
    title: "Books that survive<br><em>Shor's algorithm.</em>",
    maxGap: 0.9,
    marks: [["QUANTUM_UNSAFE", bad], ["NAUGHTY", bad], ["\\(DRILL\\)", mark], ["quantum canary tripped", hi]],
    cards: [
      { at: L("pq", 0), h: "QuantumCanary", p: "contract <code>0.0.11757971</code>: trips only if someone solves a secp256k1 discrete log", color: "#9b7bff" },
      { at: L("pq", 1), h: "Dry run, never published", p: "classical elves → <code>QUANTUM_UNSAFE</code>; ML-DSA-44 hybrid elves keep their revenue", color: "#9b7bff" },
    ],
  },
};
