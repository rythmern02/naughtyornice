// Hero and The List, one continuous take on the live site, timed to the narration.
import { readFileSync } from "node:fs";

const SITE = "https://naughtyornice-tinsel-98b18833c17c.herokuapp.com/";
const tl = JSON.parse(readFileSync(new URL("../out/timeline.json", import.meta.url)));
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
// this take starts when the title card hands over (tl.intro seconds into the film)
const at = (id, i) => S[id].lines[i].start - tl.intro;
const total = S.hero.dur + S.list.dur - tl.intro + 0.6; // +0.6: room for the crossfade out

export default {
  async prepare(p) {
    await p.goto(SITE, 1000);
    // wait for the live numbers and the globe
    for (let i = 0; i < 120; i++) {
      const ready = await p.eval(`(() => { const t = document.body.innerText; return !/Reading the ledger/.test(t) && !!document.querySelector('#board [id^="elf-"]'); })()`);
      if (ready) break;
      await p.sleep(500);
    }
    await p.sleep(3000);
    await p.eval("document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0)");
    await p.move(1700, 300, 10);
    await p.sleep(500);
  },
  async run(p) {
    const until = async (s) => {
      const left = s - p.clock();
      if (left > 0) await p.sleep(left * 1000);
    };
    // hero: drift toward the globe, spin it, then swirl the snow
    await p.move(1500, 420, 1800);
    await until(at("hero", 2) - 0.3);
    await p.drag(1130, 470, 1420, 440, 900);
    await until(at("hero", 3) + 0.4);
    await p.move(1270, 380, 500);
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 1270, y: 380, button: "left", clickCount: 1 });
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1270, y: 380, button: "left", clickCount: 1 });
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 1270, y: 380, button: "left", clickCount: 2 });
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1270, y: 380, button: "left", clickCount: 2 });
    await p.move(1700, 700, 1500);

    // The List: the live numbers and the board
    await until(at("list", 0) - 1.2);
    await p.scrollTo("#elves", 1300, 40);
    await until(at("list", 1) + 0.6);
    await p.scrollTo(await p.eval("scrollY + 220"), 1200);

    // hover an elf in the globe, then click it: its row opens
    await until(at("list", 2) - 1.6);
    await p.scrollTo(0, 1000);
    let found = false;
    for (const y of [565, 590, 540]) {
      await p.move(1100, y, 350);
      for (let x = 1100; x <= 1460 && !found; x += 8) {
        await p.move(x, y, 20);
        found = await p.eval("!!document.querySelector('.globe-tip.show')");
      }
      if (found) break;
    }
    await p.sleep(900);
    if (found) await p.click();
    await until(total);
  },
};
