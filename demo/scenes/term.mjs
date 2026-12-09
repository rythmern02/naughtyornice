// Record a terminal replay scene: node demo/rec.mjs demo/scenes/term.mjs out.mp4  (SCENE=x402)
const scene = process.env.SCENE;
export default {
  async prepare(p) {
    await p.goto(`http://127.0.0.1:5181/studio/term.html?scene=${scene}${process.env.CFG ? `&cfg=${process.env.CFG}` : ""}`, 200);
    await p.eval("window.__cur && (window.__cur.style.display = 'none')");
  },
  async run(p) {
    while (!(await p.eval("window.__started === true"))) await p.sleep(50);
    const dur = await p.eval("window.__dur");
    await p.sleep(dur * 1000);
  },
};
