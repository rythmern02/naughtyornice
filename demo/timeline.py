"""Lay the narration out in time: one scene after another, lines with breathing room.
Writes demo/out/timeline.json (scene starts and lengths, caption times) and demo/out/voice.wav.
  python3 demo/timeline.py <voice-dir>
"""
import json, sys, wave
from array import array
from pathlib import Path

ROOT = Path(__file__).parent
vo = Path(sys.argv[1])
narr = json.loads((ROOT / "narration.json").read_text())
trim = narr.get("trim", {})
LEAD, GAP, TAIL = 0.5, 0.38, 0.8
EXTRA_TAIL = {"hero": 0.4, "close": 3.0}
EXTRA_LEAD = {"close": 2.2}
RATE = 48000

def read(key):
    with wave.open(str(vo / f"{key}.wav")) as w:
        pcm = array("h", w.readframes(w.getnframes()))
    if key in trim:
        n = int(trim[key] * RATE)
        pcm = pcm[:n]
        fade = min(2400, len(pcm))
        for i in range(fade):
            pcm[len(pcm) - fade + i] = int(pcm[len(pcm) - fade + i] * (1 - i / fade))
    return pcm

t = 0.0
scenes, clips = [], []
for s in narr["scenes"]:
    start = t
    t += LEAD + EXTRA_LEAD.get(s["id"], 0)
    lines = []
    for i, text in enumerate(s["lines"]):
        pcm = read(f"{s['id']}-{i}")
        d = len(pcm) / RATE
        clips.append((t, pcm))
        lines.append({"text": text, "start": round(t, 3), "end": round(t + d, 3)})
        t += d + GAP
    t += TAIL - GAP + EXTRA_TAIL.get(s["id"], 0)
    scenes.append({"id": s["id"], "chapter": s["chapter"], "start": round(start, 3), "dur": round(t - start, 3), "lines": lines})

out = ROOT / "out"
out.mkdir(exist_ok=True)
total = t
mix = array("h", bytes(2 * int(total * RATE + RATE)))
for at, pcm in clips:
    o = int(at * RATE)
    mix[o:o + len(pcm)] = pcm
with wave.open(str(out / "voice.wav"), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(mix.tobytes())
(out / "timeline.json").write_text(json.dumps({"total": round(total, 3), "scenes": scenes}, indent=1))
for s in scenes:
    print(f"{s['id']:8} {s['start']:7.2f}  {s['dur']:6.2f}s")
print(f"total {total:.1f}s")
