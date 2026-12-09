"""Lay the CMC film's narration out in time (one WAV per line from voice.py).
Writes demo/out-cmc/timeline.json (same shape as the main film's) and demo/out-cmc/voice.wav at 48 kHz.
  python3 demo/cmc/timeline.py
"""
import json, subprocess
from pathlib import Path

ROOT = Path(__file__).parent
OUT = ROOT.parent / "out-cmc"
narr = json.loads((ROOT / "narration.json").read_text())
RATE = 48000
INTRO, VOICE_IN = 3.2, 1.6
GAP, LEAD, TAIL = 0.36, 0.5, 0.65
EXTRA_TAIL = {"hero": 0.2, "call": 0.7, "evidence": 0.5, "close": 2.4}
EXTRA_LEAD = {"close": 0.9}

def dur(f):
    return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)]))

scenes, clips, t = [], [], 0.0
for s in narr["scenes"]:
    sid, start = s["id"], t
    t = VOICE_IN if sid == "hero" else t + LEAD + EXTRA_LEAD.get(sid, 0)
    lines = []
    for i, l in enumerate(s["lines"]):
        f = OUT / "voice" / f"{sid}-{i}.wav"
        d = dur(f)
        clips.append((t, f))
        lines.append({"text": l["text"], "start": round(t, 3), "end": round(t + d, 3)})
        t += d + (GAP if i + 1 < len(s["lines"]) else 0)
    t += TAIL + EXTRA_TAIL.get(sid, 0)
    if sid == "hero":
        t = max(t, INTRO + 6)
    scenes.append({"id": sid, "chapter": s["chapter"], "start": round(start, 3), "dur": round(t - start, 3), "lines": lines})

total = t
inputs, chains = [], []
for i, (at, f) in enumerate(clips):
    inputs += ["-i", str(f)]
    chains.append(f"[{i}:a]aresample={RATE},adelay={int(at * 1000)}:all=1[a{i}]")
chains.append("".join(f"[a{i}]" for i in range(len(clips))) + f"amix=inputs={len(clips)}:normalize=0,apad,atrim=0:{total:.3f}[out]")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *inputs, "-filter_complex", ";".join(chains), "-map", "[out]", "-ac", "1", "-ar", str(RATE), str(OUT / "voice.wav")], check=True)
(OUT / "timeline.json").write_text(json.dumps({"total": round(total, 3), "intro": INTRO, "scenes": scenes}, indent=1))
for s in scenes:
    print(f"{s['id']:9} {s['start']:7.2f}  {s['dur']:6.2f}s")
print(f"total {total:.1f}s")
