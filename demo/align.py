"""Find where each narration line starts and ends inside its scene's voice clip.
  python3 demo/align.py   (reads demo/out/el/<scene>.wav, writes demo/out/el/align.json)
Words come from a local faster-whisper model; lines are matched to them with a sequence diff, so
spelled-out names ("C.C.I.P.") and small slips do not break the alignment.
"""
import difflib, glob, json, re
from pathlib import Path
from faster_whisper import WhisperModel

ROOT = Path(__file__).parent
EL = ROOT / "out" / "el"
narr = json.loads((ROOT / "narration.json").read_text())
snap = sorted(glob.glob(str(Path.home() / ".cache/huggingface/hub/models--Systran--faster-whisper-medium/snapshots/*")))[-1]
model = WhisperModel(snap, device="cpu", compute_type="int8", cpu_threads=8, local_files_only=True)
norm = lambda s: [w for w in re.sub(r"[^a-z0-9 ]", " ", s.lower().replace("naughtyornice", "naughty or nice")).split() if w]

out = {}
for s in narr["scenes"]:
    segs, _ = model.transcribe(str(EL / f"{s['id']}.wav"), word_timestamps=True, language="en", beam_size=5)
    words = [w for sg in segs for w in sg.words]
    heard = [(norm(w.word) or [""])[0] for w in words]
    script, owner = [], []
    for i, line in enumerate(s["lines"]):
        for w in norm(line):
            script.append(w); owner.append(i)
    sm = difflib.SequenceMatcher(a=script, b=heard, autojunk=False)
    first, last = {}, {}
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            li = owner[a + k]
            first.setdefault(li, b + k)
            last[li] = b + k
    lines = []
    for i, text in enumerate(s["lines"]):
        st = words[first[i]].start if i in first else None
        en = words[last[i]].end if i in last else None
        lines.append({"text": text, "start": st, "end": en})
    # fill any line we could not match from its neighbours
    for i, l in enumerate(lines):
        if l["start"] is None:
            l["start"] = lines[i - 1]["end"] + 0.2 if i else 0.0
        if l["end"] is None:
            l["end"] = lines[i + 1]["start"] - 0.2 if i + 1 < len(lines) and lines[i + 1]["start"] else words[-1].end
    out[s["id"]] = {"speechStart": words[0].start, "speechEnd": words[-1].end, "lines": lines,
                    "heard": " ".join(w.word.strip() for w in words)}
    spans = " | ".join("%.1f-%.1f" % (l["start"], l["end"]) for l in lines)
    print("%-8s %s\n         %s" % (s["id"], spans, out[s["id"]]["heard"][:150]), flush=True)
(EL / "align.json").write_text(json.dumps(out, indent=1))
