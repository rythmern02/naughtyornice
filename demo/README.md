# Demo film

How the demo video was made. Every terminal scene replays a real run recorded on 2026-12-06 against Hedera testnet, Sepolia and the live fleet (`studio/casts/*.json`: the command's output with its timings). Long runs are shown faster, and the on-screen label says by how much.

1. **Capture real runs:** `node demo/cap.mjs <out.json> "<shown command>" -- <real command>`. `demo/mcp-session.mjs` is the MCP client session: it lists the tools, reads a verdict and buys from an elf.
2. **Narration:** `narration.json` holds the script. Voice lines come from a local text-to-speech model. Timings are checked with a local speech-to-text model.
3. **Timeline:** `python3 demo/timeline.py <voice-dir>` lays the lines out in time. It writes `out/timeline.json` and `out/voice.wav`.
4. **Record:** serve `demo/` on port 5181 (`python3 -m http.server 5181 --bind 127.0.0.1`), then:
   - **Website:** `node demo/rec.mjs demo/scenes/home.mjs out/scenes/home.mp4` records the live site.
   - **Terminal scenes:** `SCENE=<id> node demo/rec.mjs demo/scenes/term.mjs …` records each one. The player is `studio/term.html`, and its cards are configured in `studio/scenes.js`.
   - **Closing scene:** `PART=a|b node demo/rec.mjs demo/scenes/close.mjs …`.

   The recorder drives Chrome for Testing over the DevTools protocol and keeps its screencast. It needs no extra packages.
5. **Captions and music:** `node demo/captions.mjs` and `python3 demo/music.py 222 demo/out/music.wav`. The music is an original synthesized bed.
6. **Cut:** `python3 demo/compose.py` writes `out/naughtyornice-demo.mp4` (1080p30, about 3:40).

## The CoinMarketCap cut (2:17)

`demo/cmc/` makes a second, shorter film for the Build with CMC hackathon, with the same tools. It records against the live CMC deployment (`naughtyornice-cmc`).

1. **Real run:** `node demo/cap.mjs demo/studio/casts/cmc-call.json "<shown>" -- node demo/cmc/call.mjs <fleet-url> 0.0.731861` pays Tinsel over x402 on testnet.
2. **Voice:** `demo/cmc/narration.json` holds the script (captions, plus a spoken form for names). `demo/cmc/voice.py` speaks each line with the open Kokoro-82M model (voice `af_heart`), run from a Python env that has `kokoro` installed.
3. **Timeline, music, captions:** `python3 demo/cmc/timeline.py`, `python3 demo/music.py <total+1> demo/out-cmc/music.wav`, `DEMO_OUT=out-cmc node demo/captions.mjs`.
4. **Record:** with `demo/` served on port 5181, `SCENE=<intro|hero|cmc|briefs|signals|santa|evidence|close> node demo/rec.mjs demo/cmc/web.mjs demo/out-cmc/scenes/<scene>.mp4`, and `CFG=scenes-cmc SCENE=call node demo/rec.mjs demo/scenes/term.mjs demo/out-cmc/scenes/call.mp4`.
5. **Cut:** `python3 demo/cmc/compose.py` writes `demo/out-cmc/naughtyornice-cmc-demo.mp4` (1080p60, under X's 2:20 upload limit).
