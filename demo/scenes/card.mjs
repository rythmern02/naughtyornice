// Record a full-screen studio card for CARD_S: CARD=intro CARD_S=3.8 node demo/rec.mjs demo/scenes/card.mjs out.mp4
export default {
  async prepare(p) {
    await p.goto(`http://127.0.0.1:5181/studio/${process.env.CARD}.html`, 800); // warms the font cache
    await p.move(-60, -60, 10);
  },
  async run(p) {
    // reload inside the recording, so the card's animation starts on the first frames
    await p.send("Page.reload", {});
    await p.sleep(Number(process.env.CARD_S) * 1000);
  },
};
