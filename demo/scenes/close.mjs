// Close: the Built-on section of the live site (every card links to its contract), then the end card.
import { readFileSync } from "node:fs";

const SITE = "https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/";
const tl = JSON.parse(readFileSync(new URL("../out/timeline.json", import.meta.url)));
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
const part = process.env.PART ?? "a";
const splitAt = S.close.lines[1].start - S.close.start - 0.35; // the end card lands with the last line

export default {
  async prepare(p) {
    if (part === "a") {
      await p.goto(SITE, 4000);
      for (let i = 0; i < 60; i++) {
        if (await p.eval("!!document.querySelector('#board [id^=\"elf-\"]')")) break;
        await p.sleep(500);
      }
      await p.eval("document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, document.querySelector('#stack').getBoundingClientRect().top + scrollY - 40)");
      await p.sleep(2500);
      await p.move(1700, 900, 10);
    } else {
      await p.goto("http://127.0.0.1:5181/studio/end.html", 0);
      await p.eval("window.__cur && (window.__cur.style.display = 'none')");
    }
  },
  async run(p) {
    if (part === "a") {
      // glide across the four partner cards so each lights up in its own tint
      const cards = await p.eval(`[...document.querySelectorAll('.partner')].map(e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.55 }; })`);
      const per = (splitAt * 1000 - 400) / Math.max(1, cards.length);
      for (const c of cards) {
        await p.move(c.x, c.y, Math.min(650, per * 0.6));
        await p.sleep(Math.max(0, per - 650));
      }
    } else {
      await p.sleep((S.close.dur - splitAt) * 1000);
    }
  },
};
