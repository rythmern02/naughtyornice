// Render each narration line as a transparent 1920×1080 caption PNG (demo/out/captions/NNN.png).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const OUTD = process.env.DEMO_OUT ?? "out";
const tl = JSON.parse(readFileSync(new URL(`./${OUTD}/timeline.json`, import.meta.url)));
const outDir = new URL(`./${OUTD}/captions/`, import.meta.url).pathname;
mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "non-cap-"));
const port = 9900 + Math.floor(Math.random() * 90);
const chrome = spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--headless=new", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
  if (!ws) await sleep(250);
}
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
  }
});
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
await send("Page.navigate", { url: "http://127.0.0.1:5181/studio/caption.html?t=" });
await sleep(1500);
await send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
let n = 0;
for (const s of tl.scenes)
  for (const l of s.lines) {
    await send("Runtime.evaluate", { expression: `document.getElementById('c').textContent = ${JSON.stringify(l.text)}; document.fonts.ready`, awaitPromise: true });
    await sleep(60);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${String(n++).padStart(3, "0")}.png`), Buffer.from(data, "base64"));
  }
chrome.kill();
try { rmSync(profile, { recursive: true, force: true }); } catch {}
console.log(`${n} captions`);
process.exit(0);
