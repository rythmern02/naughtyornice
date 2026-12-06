"""Cut the recorded scenes to the narration, lay captions over them, mix voice and music.
  python3 demo/compose.py   ->  demo/out/naughtyornice-demo.mp4
"""
import json, subprocess
from pathlib import Path

ROOT = Path(__file__).parent
OUT = ROOT / "out"
tl = json.loads((OUT / "timeline.json").read_text())
S = {s["id"]: s for s in tl["scenes"]}
close_split = S["close"]["lines"][1]["start"] - S["close"]["start"] - 0.35

# (clip, seconds) in film order
cuts = [("home", S["hero"]["dur"] + S["list"]["dur"])]
cuts += [(k, S[k]["dur"]) for k in ["x402", "ledger", "judge", "ens", "uniswap", "mcp", "auto", "pq"]]
cuts += [("close_a", close_split), ("close_b", S["close"]["dur"] - close_split)]

inputs, chains, labels = [], [], []
for i, (name, d) in enumerate(cuts):
    inputs += ["-i", str(OUT / "scenes" / f"{name}.mp4")]
    fade = 0.28
    chains.append(
        f"[{i}:v]trim=0:{d:.3f},setpts=PTS-STARTPTS,fps=30,format=yuv420p,"
        f"fade=t=in:st=0:d={fade}" + ("" if i == 0 else "") + f",fade=t=out:st={d - fade:.3f}:d={fade}[v{i}]"
    )
    labels.append(f"[v{i}]")
# no fade-in from black on the very first frame would look abrupt; keep it. The last clip fades out longer.
chains.append(f"{''.join(labels)}concat=n={len(cuts)}:v=1:a=0[base]")

caps = []
for s in tl["scenes"]:
    for l in s["lines"]:
        caps.append(l)
n0 = len(cuts)
# one transparent caption track: each PNG held for its line, a blank between lines
blank = OUT / "captions" / "blank.png"
if not blank.exists():
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black@0.0:s=1920x1080,format=rgba", "-frames:v", "1", str(blank)], check=True)
lst, t = [], 0.0
for j, l in enumerate(caps):
    a, b = l["start"] - 0.05, l["end"] + 0.25
    if a > t:
        lst += [f"file '{blank}'", f"duration {a - t:.3f}"]
    lst += [f"file '{OUT / 'captions' / f'{j:03d}.png'}'", f"duration {b - a:.3f}"]
    t = b
lst += [f"file '{blank}'", f"duration {max(0.1, tl['total'] - t):.3f}", f"file '{blank}'"]
(OUT / "captions" / "track.txt").write_text("\n".join(lst))
inputs += ["-f", "concat", "-safe", "0", "-i", str(OUT / "captions" / "track.txt")]
chains.append(f"[{n0}:v]fps=30,format=rgba[cap]")
chains.append("[base][cap]overlay=0:0:shortest=0:eof_action=pass[capd]")
prev = "capd"
chains.append(f"[{prev}]trim=0:{tl['total']:.3f},format=yuv420p[vout]")

na = n0 + 1
inputs += ["-i", str(OUT / "voice.wav"), "-i", str(OUT / "music.wav")]
chains.append(f"[{na}:a]aformat=channel_layouts=stereo,asplit=2[vo][key]")
chains.append(f"[{na + 1}:a]volume=-17dB[mus]")
chains.append("[mus][key]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=450[duck]")
chains.append(f"[vo][duck]amix=inputs=2:normalize=0,atrim=0:{tl['total']:.3f},afade=t=out:st={tl['total'] - 3:.3f}:d=3,loudnorm=I=-15:TP=-1.5:LRA=9[aout]")

cmd = ["ffmpeg", "-y", "-loglevel", "error", *inputs, "-filter_complex", ";".join(chains),
       "-map", "[vout]", "-map", "[aout]", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p",
       "-r", "30", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", str(OUT / "naughtyornice-demo.mp4")]
subprocess.run(cmd, check=True)
print(OUT / "naughtyornice-demo.mp4")
