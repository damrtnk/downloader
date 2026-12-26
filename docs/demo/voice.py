"""The guide video's voice and sounds, made on this computer for free (Kokoro-82M, Apache 2.0).

Setup, in a scratch folder: uv venv --python 3.12 env && uv pip install --python env/bin/python kokoro-onnx soundfile
and kokoro-v1.0.onnx, voices-v1.0.bin from github.com/thewh1teagle/kokoro-onnx (release model-files-v1.0).
Run: env/bin/python voice.py <model.onnx> <voices.bin> <folder for voice.wav and voice.json>
"""
import json, subprocess, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
LINES = [("Stop pasting links into sketchy downloader sites.", .12), ("This is a free browser that saves the video for you.", .22),
         ("Open the page.", .12), ("It finds the video.", .12), ("Hit download. Done.", .3),
         ("Or don't even click. Tell your AI agent, and it saves the file.", .3), ("It's open source. No ads. No account.", .12),
         ("Send this to someone who still uses those sites.", .35)]
model, voices, out = sys.argv[1:4]
r, k, parts, t, marks = 24000, Kokoro(model, voices), [], 0, []
for text, gap in LINES:
    a, _ = k.create(text, voice='am_michael', speed=1.18, lang='en-us')
    nz = np.where(abs(a) > .006)[0]
    a = a[max(0, nz[0] - 2400):nz[-1] + 1800]
    marks.append([round(t, 3), round(t + len(a) / r, 3), text])
    parts += [a, np.zeros(int(gap * r))]
    t += len(a) / r + gap
voice = np.concatenate(parts)
sf.write(out + '/dry.wav', voice, r)
fx, rng = np.zeros(len(voice)), np.random.default_rng(1)
def put(at, x):
    i = int(at * r); x = x[:len(fx) - i]; fx[i:i + len(x)] += x
def click(at):
    n = np.arange(int(.03 * r)) / r; put(at, .35 * np.sin(2 * np.pi * 1900 * n) * np.exp(-n * 220))
def ding(at):
    n = np.arange(int(.5 * r)) / r; put(at, .1 * np.sin(2 * np.pi * 880 * n) * np.exp(-n * 9)); put(at + .09, .12 * np.sin(2 * np.pi * 1318.5 * n) * np.exp(-n * 8))
def whoosh(at):
    n = int(.28 * r); w = np.convolve(rng.normal(size=n), np.ones(14) / 14, 'same') * np.sin(np.linspace(0, np.pi, n)) ** 2; put(max(0, at - .14), .28 * w)
s = [m[0] for m in marks]
click(.55); ding(1.9); click(s[2] + .02); click(s[4] + .25); ding(s[4] + .8); ding(s[5] + 2.6)
for i in (1, 2, 3, 5, 6): whoosh(s[i])
sf.write(out + '/mix.wav', voice + fx, r)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', out + '/mix.wav', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=7', '-ar', '48000', '-ac', '2', out + '/voice.wav'], check=True)
json.dump(marks, open(out + '/voice.json', 'w'))
print(round(t, 2), 's')
