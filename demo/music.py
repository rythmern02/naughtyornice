"""An original, quiet music bed for the demo: a slow pad with soft celesta-like bells.
  python3 demo/music.py <seconds> <out.wav>
"""
import sys, wave
import numpy as np

SR = 48000
dur = float(sys.argv[1])
n = int(dur * SR)
t = np.arange(n) / SR
out = np.zeros((n, 2))

def note(m):
    return 440.0 * 2 ** ((m - 69) / 12)

# Cmaj9 – Am9 – Fmaj7#11 – Gsus, four bars of 4 at 76 bpm, looped
bpm = 76
bar = 4 * 60 / bpm
chords = [[48, 55, 64, 71, 74], [45, 52, 60, 67, 71], [41, 48, 57, 64, 71], [43, 50, 55, 62, 69]]

def pad(f, start, length):
    i0, i1 = int(start * SR), min(n, int((start + length + 1.5) * SR))
    if i0 >= n:
        return
    tt = np.arange(i1 - i0) / SR
    env = np.minimum(1, tt / 1.2) * np.clip((length + 1.5 - tt) / 1.5, 0, 1)
    sig = sum(np.sin(2 * np.pi * f * d * tt + p) for d, p in [(1, 0), (1.003, 1.1), (0.997, 2.3)]) / 3
    sig += 0.25 * np.sin(2 * np.pi * 2 * f * tt)
    lfo = 0.5 + 0.5 * np.sin(2 * np.pi * 0.11 * tt + f)
    out[i0:i1, 0] += sig * env * (0.6 + 0.4 * lfo)
    out[i0:i1, 1] += sig * env * (1.0 - 0.4 * lfo)

def bell(f, start, vel, pan):
    i0 = int(start * SR)
    if i0 >= n:
        return
    i1 = min(n, i0 + int(3.2 * SR))
    tt = np.arange(i1 - i0) / SR
    env = np.exp(-tt * 2.2) * np.minimum(1, tt / 0.004)
    sig = np.sin(2 * np.pi * f * tt) + 0.35 * np.sin(2 * np.pi * f * 4.0 * tt) * np.exp(-tt * 6) + 0.18 * np.sin(2 * np.pi * f * 2.76 * tt) * np.exp(-tt * 4)
    out[i0:i1, 0] += sig * env * vel * (1 - pan)
    out[i0:i1, 1] += sig * env * vel * pan

rng = np.random.default_rng(12)
k = 0
s = 0.0
while s < dur:
    ch = chords[k % 4]
    for m in ch[:4]:
        pad(note(m), s, bar)
    out_bass = ch[0] - 12
    pad(note(out_bass), s, bar)
    # sparse bells from the chord, an octave or two up
    beats = sorted(rng.choice(8, size=3 if k % 2 == 0 else 2, replace=False))
    for b in beats:
        m = int(rng.choice(ch[1:])) + 24
        bell(note(m), s + b * bar / 8, 0.22 + 0.1 * rng.random(), 0.25 + 0.5 * rng.random())
    s += bar
    k += 1

# simple stereo room: a few diffuse echoes
for d, g in [(0.083, 0.35), (0.131, 0.28), (0.197, 0.22), (0.293, 0.16), (0.41, 0.1)]:
    o = int(d * SR)
    out[o:, 0] += g * out[:-o, 1]
    out[o:, 1] += g * out[:-o, 0]

fade_in, fade_out = int(2.5 * SR), int(4 * SR)
out[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
out[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None]
out /= np.abs(out).max()
out *= 0.8
pcm = (out * 32767).astype("<i2")
with wave.open(sys.argv[2], "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
print(f"{sys.argv[2]}: {dur:.1f}s")
