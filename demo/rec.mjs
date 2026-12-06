// Record one scene of the demo: drive Chrome for Testing over DevTools and keep its screencast frames.
// No extra packages: Node 24's WebSocket talks CDP directly.
//   node demo/rec.mjs <scene.mjs> <out.mp4> [--show]
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CHROME = `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const [sceneFile, outFile] = process.argv.slice(2);
const W = 1920;
const H = 1080;
const FPS = Number(process.env.FPS ?? 60);
// SLOW=k records in slow motion: the page's clock runs k times slower and the footage is sped back up,
// so a heavy WebGL page gets k times as many real frames per second of film.
const K = Number(process.env.SLOW ?? 1);
const WARP = `(() => { const k = ${K}; if (k === 1 || window.__warp) return; window.__warp = k;
  const pn = performance.now.bind(performance), p0 = pn(); performance.now = () => p0 + (pn() - p0) / k;
  const dn = Date.now, d0 = dn(); Date.now = () => d0 + (dn() - d0) / k;
  const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (cb) => raf(() => cb(performance.now()));
  const st = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => st(f, (ms || 0) * k, ...a);
  const si = window.setInterval.bind(window); window.setInterval = (f, ms, ...a) => si(f, (ms || 0) * k, ...a);
})()`;

const profile = mkdtempSync(join(tmpdir(), "non-rec-"));
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--headless=new",
    "--use-angle=metal",
    "--enable-gpu-rasterization",
    "--ignore-gpu-blocklist",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--force-color-profile=srgb",
    `--window-size=${W},${H}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find((t) => t.type === "page");
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
  if (!ws) await sleep(250);
}
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener("message", (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
  } else for (const l of listeners) l(msg);
});
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });

// a visible cursor, since a headless page has none
const CURSOR = `(() => { if (window.__cur) return; const c = document.createElement('div'); window.__cur = c;
  c.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);transition:transform 0s;filter:drop-shadow(0 2px 4px rgba(0,0,0,.6))';
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13 19.4 L10.2 13 L16 13 Z" fill="#f1efea" stroke="#08080a" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  document.documentElement.appendChild(c);
  addEventListener('mousemove', e => c.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 2) + 'px)', true);
  addEventListener('mousedown', () => { c.animate([{scale:1},{scale:.8},{scale:1}], {duration:220}); }, true);
})()`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: WARP });
await send("Animation.enable");
await send("Animation.setPlaybackRate", { playbackRate: 1 / K });
await send("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener('DOMContentLoaded', () => ${CURSOR})` });

const frames = [];
const frameDir = mkdtempSync(join(tmpdir(), "non-frames-"));
let recording = false;
listeners.push((msg) => {
  if (msg.method !== "Page.screencastFrame") return;
  const { data, metadata, sessionId } = msg.params;
  send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  if (!recording) return;
  const f = join(frameDir, `${String(frames.length).padStart(6, "0")}.jpg`);
  writeFileSync(f, Buffer.from(data, "base64"));
  frames.push({ f, t: metadata.timestamp });
});

let mouse = { x: W / 2, y: H / 2 };
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const api = {
  W,
  H,
  K,
  /** sleep in film time */
  sleep: (ms) => sleep(ms * K),
  /** film seconds since recording started */
  clock: () => (Date.now() / 1000 - (globalThis.__recT0 ?? Date.now() / 1000)) / K,
  send,
  eval: async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.value,
  goto: async (url, settle = 1500) => {
    const loaded = new Promise((r) => {
      const l = (m) => m.method === "Page.loadEventFired" && (listeners.splice(listeners.indexOf(l), 1), r());
      listeners.push(l);
    });
    await send("Page.navigate", { url });
    await Promise.race([loaded, sleep(20000)]);
    await send("Runtime.evaluate", { expression: CURSOR });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mouse.x, y: mouse.y });
    await sleep(settle);
  },
  move: async (x, y, ms = 700) => {
    ms *= K;
    // time-based, so a slow machine drops steps instead of stretching the move
    const from = { ...mouse };
    const t0 = Date.now();
    for (;;) {
      const u = Math.min(1, (Date.now() - t0) / ms);
      const k = ease(u);
      mouse = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k };
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mouse.x, y: mouse.y });
      if (u >= 1) break;
      await sleep(12);
    }
  },
  click: async (x, y) => {
    if (x != null) await api.move(x, y);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: mouse.x, y: mouse.y, button: "left", clickCount: 1 });
    await sleep(60);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mouse.x, y: mouse.y, button: "left", clickCount: 1 });
  },
  drag: async (x1, y1, x2, y2, ms = 900) => {
    await api.move(x1, y1, 400);
    ms *= K;
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", clickCount: 1 });
    const t0 = Date.now();
    for (;;) {
      const u = Math.min(1, (Date.now() - t0) / ms);
      const k = ease(u);
      mouse = { x: x1 + (x2 - x1) * k, y: y1 + (y2 - y1) * k };
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mouse.x, y: mouse.y, buttons: 1 });
      if (u >= 1) break;
      await sleep(12);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: mouse.x, y: mouse.y, button: "left", clickCount: 1 });
  },
  /** Center of the first element matching a selector, in viewport pixels. */
  at: async (sel) =>
    api.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, w: r.width, h: r.height }; })()`),
  /** Smoothly scroll the page to y (or to an element's top minus offset) over ms. */
  scrollTo: async (target, ms = 1400, offset = 90) => {
    const expr = typeof target === "number" ? String(target) : `(document.querySelector(${JSON.stringify(target)}).getBoundingClientRect().top + scrollY - ${offset})`;
    await api.eval(`new Promise(r => { const y0 = scrollY, y1 = ${expr}, t0 = performance.now(), d = ${ms};
      const e = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t+2,3)/2;
      const f = now => { const k = Math.min(1, (now - t0) / d); scrollTo(0, y0 + (y1 - y0) * e(k)); k < 1 ? requestAnimationFrame(f) : r(); };
      requestAnimationFrame(f); })`);
  },
};

const scene = (await import(pathToFileURL(resolve(sceneFile)).href)).default;
if (scene.prepare) await scene.prepare(api);
await send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
await sleep(300);
recording = true;
const t0 = Date.now() / 1000;
globalThis.__recT0 = t0;
await scene.run(api);
const t1 = Date.now() / 1000;
recording = false;
await send("Page.stopScreencast");
chrome.kill();

// constant frame rate: hold each frame until the next one arrives
const list = [];
for (let i = 0; i < frames.length; i++) {
  const next = i + 1 < frames.length ? frames[i + 1].t : t1;
  const start = i === 0 ? t0 : frames[i].t;
  list.push(`file '${frames[i].f}'`, `duration ${Math.max(0.001, (next - start) / K).toFixed(4)}`);
}
list.push(`file '${frames.at(-1).f}'`);
writeFileSync(join(frameDir, "list.txt"), list.join("\n"));
mkdirSync(resolve(outFile, ".."), { recursive: true });
const r = spawnSync(
  "ffmpeg",
  ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frameDir, "list.txt"), "-vf", `fps=${FPS},scale=${W}:${H}:flags=lanczos,format=yuv420p`, "-c:v", "libx264", "-preset", "medium", "-crf", "16", outFile],
  { stdio: "inherit" },
);
console.log(`${outFile}: ${frames.length} frames over ${(t1 - t0).toFixed(1)}s (${((frames.length * K) / (t1 - t0)).toFixed(1)} fps of film, slow ×${K})`);
rmSync(frameDir, { recursive: true, force: true });
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(r.status ?? 1);
