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
