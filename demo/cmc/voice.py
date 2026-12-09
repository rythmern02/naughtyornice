"""Speak each narration line with Kokoro-82M, one WAV per line (demo/out-cmc/voice/<scene>-<n>.wav).
  <venv with kokoro>/bin/python demo/cmc/voice.py
"""
import json
from pathlib import Path
import numpy as np, soundfile as sf
from kokoro import KPipeline

ROOT = Path(__file__).parent
OUT = ROOT.parent / "out-cmc" / "voice"
OUT.mkdir(parents=True, exist_ok=True)
narr = json.loads((ROOT / "narration.json").read_text())
v = narr["voice"]
pipe = KPipeline(lang_code="a")
for s in narr["scenes"]:
    for i, line in enumerate(s["lines"]):
        chunks = [a for _, _, a in pipe(line["say"], voice=v["voice"], speed=v["speed"])]
        audio = np.concatenate([np.asarray(c) for c in chunks])
        sf.write(OUT / f"{s['id']}-{i}.wav", audio, 24000)
        print(f"{s['id']}-{i}  {len(audio) / 24000:5.2f}s")
