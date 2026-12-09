// The CMC film's terminal scene (term.html?cfg=scenes-cmc&scene=call).
const tl = await (await fetch("../out-cmc/timeline.json")).json();
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
const L = (id, i, d = 0.2) => S[id].lines[i].start - S[id].start + d;

export default {
  call: {
    cast: "cmc-call",
    duration: S.call.dur,
    date: "2026-12-09",
    kicker: "CoinMarketCap · Hedera · x402",
    title: "Hire an elf,<br><em>get CMC data.</em>",
    outSeconds: Math.min(S.call.dur - 4, L("call", 2) + 1.5),
    maxGap: 2.5,
    marks: [
      ["← 200", "mark"],
      ["matches response: true", "mark"],
      ['"source": "coinmarketcap"', "gold"],
      ['"(RANK_OVER_500|THIN_VOLUME_UNDER_1PCT_OF_MCAP)"', "gold"],
      ['"name": "SaucerSwap"', "hi"],
      ["0\\.0\\.\\d+@\\d+\\.\\d+", "dim"],
      ["402 Payment Required", "hi"],
    ],
    cards: [
      { at: L("call", 0), h: "Paid over x402", p: "<code>USDC</code> on <code>hedera:testnet</code>, live deployment" },
      { at: L("call", 1), h: "Hedera id → CMC asset", p: "<code>/v2/cryptocurrency/info?address=0.0.731861</code> → SaucerSwap", color: "#3861fb" },
      { at: L("call", 2), h: "CMC market data", p: "<code>/v2/cryptocurrency/quotes/latest</code>: price, rank, volume, CMC risk flags", color: "var(--gold)" },
      { at: L("call", 3), h: "Signed receipt", p: "the elf signs a hash of the exact response" },
    ],
  },
};
