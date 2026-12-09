// The CMC film's web takes, each timed to its narration lines (demo/out-cmc/timeline.json).
//   SCENE=hero|cmc|briefs|signals|santa|evidence|intro|close node demo/rec.mjs demo/cmc/web.mjs demo/out-cmc/scenes/<scene>.mp4
import { readFileSync } from "node:fs";

const SITE = "https://naughtyornice-cmc-f1fb3c7070bd.herokuapp.com";
const STUDIO = "http://127.0.0.1:5181/studio";
const tl = JSON.parse(readFileSync(new URL("../out-cmc/timeline.json", import.meta.url)));
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
const id = process.env.SCENE;
const sc = S[id];
/** seconds into this take when line i starts */
const at = (i) => sc.lines[i].start - sc.start;
const length = id === "intro" ? tl.intro + 0.6 : id === "hero" ? sc.dur - tl.intro + 0.6 : sc.dur + 0.6;
const top = (sel, off = 40) => `(document.querySelector(${JSON.stringify(sel)}).closest('section').getBoundingClientRect().top + scrollY - ${off})`;

async function cmcPage(p) {
  await p.goto(`${SITE}/cmc`, 1500);
  for (let i = 0; i < 60; i++) {
    if (await p.eval("!!document.querySelector('#briefs .card') && !!document.querySelector('#grades tr')")) break;
    await p.sleep(400);
  }
  // 1.4x so the page reads at 1080p
  await p.eval("document.documentElement.style.scrollBehavior = 'auto'; document.documentElement.style.zoom = '1.4'");
  await p.sleep(1200);
}
const jump = (p, sel, off) => p.eval(`scrollTo(0, ${top(sel, off)})`);
const glide = async (p, sel, ms = 1400, off = 40) => p.scrollTo(await p.eval(top(sel, off)), ms);
const centre = (p, sel, i = 0) => p.eval(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const hover = async (p, sel, i = 0, ms = 700) => {
  const c = await centre(p, sel, i);
  if (c) await p.move(c.x, c.y, ms);
};

const takes = {
  intro: {
    prepare: (p) => p.goto(`${STUDIO}/intro-cmc.html`, 0).then(() => p.eval("window.__cur && (window.__cur.style.display = 'none')")),
    run: async () => {},
  },
  close: {
    prepare: (p) => p.goto(`${STUDIO}/end-cmc.html`, 0).then(() => p.eval("window.__cur && (window.__cur.style.display = 'none')")),
    run: async () => {},
  },
  hero: {
    async prepare(p) {
      await p.goto(`${SITE}/`, 1000);
      for (let i = 0; i < 120; i++) {
        if (await p.eval(`!!document.querySelector('#board [id^="elf-"]')`)) break;
        await p.sleep(500);
      }
      await p.sleep(3000);
      await p.eval("document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0)");
      await p.move(1700, 300, 10);
    },
    async run(p, until) {
      const off = tl.intro; // this take starts when the title card hands over
      await p.move(1500, 420, 1800);
      await until(at(1) - off - 0.4);
      await p.drag(1130, 470, 1420, 440, 1100);
      await until(at(2) - off - 0.2);
      await p.scrollTo("#elves", 1600, 40);
      await p.move(1200, 640, 1400);
    },
  },
  cmc: {
    prepare: async (p) => {
      await cmcPage(p);
      await p.eval("scrollTo(0, 0)");
      await p.move(1500, 760, 10);
    },
    async run(p, until) {
      await p.move(1100, 640, 2200);
      await until(at(1) - 0.6);
      await glide(p, "#endpoints", 1500, 30);
      for (let i = 0; i < 6; i++) {
        await hover(p, "#endpoints tr", i, 500);
        await p.sleep(520);
      }
    },
  },
  briefs: {
    prepare: async (p) => {
      await cmcPage(p);
      await jump(p, "#paid", 30);
      await p.move(1600, 820, 10);
    },
    async run(p, until) {
      await hover(p, "#paid .card a", 0, 1200);
      await p.sleep(1600);
      await hover(p, "#paid .card a", 2, 900);
      await until(at(1) - 0.8);
      await glide(p, "#briefs", 1400, 30);
      await hover(p, "#briefs .card:nth-child(2) .flag.m", 0, 800);
      await p.sleep(900);
      await hover(p, "#briefs .card:nth-child(2) .flag.m", 1, 500);
      await until(at(2) - 0.2);
      await hover(p, "#briefs .flag:not(.m)", 0, 800);
    },
  },
  signals: {
    prepare: async (p) => {
      await cmcPage(p);
      await jump(p, "#contexts", 30);
      await p.move(1600, 820, 10);
    },
    async run(p, until) {
      await hover(p, "#contexts .card h3", 0, 1400);
      await until(at(1) - 0.2);
      await hover(p, "#contexts .card .px", 0, 800);
      await p.sleep(1300);
      await hover(p, "#contexts .card dd", 2, 700);
      await p.sleep(1300);
      await hover(p, "#contexts .card dd", 6, 700);
    },
  },
  santa: {
    prepare: async (p) => {
      await cmcPage(p);
      await jump(p, "#sellers", 30);
      await p.move(1600, 820, 10);
    },
    async run(p, until) {
      for (let i = 0; i < 4; i++) {
        await hover(p, "#sellers .pill", i, 600);
        await p.sleep(450);
      }
      await until(at(1) - 0.4);
      await p.scrollTo(await p.eval(`document.querySelector('#grades').closest('.wrap').getBoundingClientRect().top + scrollY - 260`), 1400);
      for (let i = 0; i < 6; i++) {
        await hover(p, "#grades .pill", i, 500);
        await p.sleep(700);
      }
      await until(at(2) + 0.6);
      await p.scrollTo(await p.eval(`document.querySelector('#sellers').closest('.wrap').getBoundingClientRect().top + scrollY - 200`), 1300);
      await hover(p, "#sellers td.mono", 1, 800);
    },
  },
  evidence: {
    prepare: async (p) => {
      await cmcPage(p);
      await jump(p, "#evidence", 30);
      await p.move(1600, 820, 10);
    },
    async run(p) {
      await hover(p, "#evfile", 0, 1200);
      await p.sleep(800);
      // start the response at its price block, then drift down through it
      await p.eval(`(() => { const e = document.querySelector('#evidence'); const lines = e.textContent.split('\\n');
        const i = lines.findIndex((l) => l.includes('"quote"')); const lh = e.scrollHeight / lines.length;
        const y0 = Math.max(0, (i - 2) * lh); e.scrollTop = y0; const t0 = performance.now();
        const f = now => { e.scrollTop = y0 + (now - t0) / 1000 * 22; if (now - t0 < 9000) requestAnimationFrame(f); }; requestAnimationFrame(f); })()`);
      await p.move(900, 600, 2000);
    },
  },
};

export default {
  prepare: (p) => takes[id].prepare(p),
  async run(p) {
    const until = async (s) => {
      const left = s - p.clock();
      if (left > 0) await p.sleep(left * 1000);
    };
    await takes[id].run(p, until);
    await until(length);
  },
};
