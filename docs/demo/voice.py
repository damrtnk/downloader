"""The guide video's voice, made on this computer for free (Kokoro-82M, Apache 2.0). No sound effects: the user hated them.

Setup, in a scratch folder: uv venv --python 3.12 env && uv pip install --python env/bin/python kokoro-onnx soundfile
and kokoro-v1.0.onnx, voices-v1.0.bin from github.com/thewh1teagle/kokoro-onnx (release model-files-v1.0).
Run: env/bin/python voice.py <model.onnx> <voices.bin> <folder for voice.wav and voice.json>
"""
import json, subprocess, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
# (line, silence after it): the pauses leave room for the picture to move.
LINES = [("This is a play button.", .2), ("Turn it, and it's a download button.", .75), ("Open a page. The video is right there.", .25),
         ("One click, and it's yours.", 1.35), ("Or let your AI agent do the clicking.", .75), ("Downloader. Free, and open source.", 1.9)]
model, voices, out = sys.argv[1:4]
r, k, parts, t, marks = 24000, Kokoro(model, voices), [np.zeros(3600)], .15, []
for text, gap in LINES:
    a, _ = k.create(text, voice='am_michael', speed=1.05, lang='en-us')
    nz = np.where(abs(a) > .006)[0]
    a = a[max(0, nz[0] - 1200):nz[-1] + 1800]
    marks.append([round(t, 3), round(t + len(a) / r, 3), text])
    parts += [a, np.zeros(int(gap * r))]
    t += len(a) / r + gap
sf.write(out + '/dry.wav', np.concatenate(parts), r)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', out + '/dry.wav', '-af', 'loudnorm=I=-15:TP=-1.5:LRA=7', '-ar', '48000', '-ac', '2', out + '/voice.wav'], check=True)
json.dump({'total': round(t, 3), 'lines': marks}, open(out + '/voice.json', 'w'))
print(json.dumps(marks), round(t, 2), 's')
