"""Lay the narration out in time from one voice clip per scene (demo/out/el/<scene>.wav + align.json).
Writes demo/out/timeline.json (scene starts and lengths, caption times) and demo/out/voice.wav.
  python3 demo/timeline.py
The film opens on a short title card (INTRO); the first line plays over it.
"""
import json, wave
from array import array
from pathlib import Path

ROOT = Path(__file__).parent
EL = ROOT / "out" / "el"
narr = json.loads((ROOT / "narration.json").read_text())
al = json.loads((EL / "align.json").read_text())
RATE = 48000
INTRO = 3.2          # title card before the site
VOICE_IN = 1.1       # first words start over the title card
LEAD, TAIL = 0.45, 0.65
EXTRA_LEAD = {"close": 1.8}
EXTRA_TAIL = {"hero": 0.3, "close": 3.2}

def clip(sid):
    with wave.open(str(EL / f"{sid}.wav")) as w:
        pcm = array("h", w.readframes(w.getnframes()))
    a = al[sid]
    i0 = max(0, int((a["speechStart"] - 0.12) * RATE))
    i1 = min(len(pcm), int((a["speechEnd"] + 0.35) * RATE))
    pcm = pcm[i0:i1]
    f = min(1200, len(pcm))
    for k in range(f):
        pcm[len(pcm) - f + k] = int(pcm[len(pcm) - f + k] * (1 - k / f))
    return pcm, i0 / RATE

scenes, clips = [], []
t = 0.0
for s in narr["scenes"]:
    sid = s["id"]
    start = t
    if sid == "hero":
        t = VOICE_IN
    else:
        t += LEAD + EXTRA_LEAD.get(sid, 0)
    pcm, off = clip(sid)
    clips.append((t, pcm))
    lines = [{"text": l["text"], "start": round(t + l["start"] - off, 3), "end": round(t + l["end"] - off, 3)} for l in al[sid]["lines"]]
    t += len(pcm) / RATE + TAIL + EXTRA_TAIL.get(sid, 0)
    if sid == "hero":
        t = max(t, INTRO + 6)
    scenes.append({"id": sid, "chapter": s["chapter"], "start": round(start, 3), "dur": round(t - start, 3), "lines": lines})

total = t
mix = array("h", bytes(2 * int(total * RATE + RATE)))
for at, pcm in clips:
    o = int(at * RATE)
    mix[o:o + len(pcm)] = pcm
out = ROOT / "out"
with wave.open(str(out / "voice.wav"), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(mix.tobytes())
(out / "timeline.json").write_text(json.dumps({"total": round(total, 3), "intro": INTRO, "scenes": scenes}, indent=1))
for s in scenes:
    print(f"{s['id']:8} {s['start']:7.2f}  {s['dur']:6.2f}s")
print(f"total {total:.1f}s")
