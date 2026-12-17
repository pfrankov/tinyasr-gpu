# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "onnxruntime==1.32.0"]
# ///
"""Independent, optional ONNX Runtime oracle for the Rust and WGSL kernels."""

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import wave

import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get("TINYASR_MODELS_DIR", ".cache")).resolve()


def verify():
    subprocess.run(["node", "scripts/cache-speakers.mjs"], cwd=ROOT, check=True,
                   env={**os.environ, "TINYASR_MODELS_DIR": str(CACHE)})
    with wave.open(str(ROOT / "tests/fixtures/ru.wav")) as clip:
        assert (clip.getframerate(), clip.getsampwidth(), clip.getnchannels()) == (16000, 2, 1)
        samples = np.frombuffer(clip.readframes(clip.getnframes()), dtype="<i2")
    audio = np.resize(samples, 160000).astype("<f4") / np.float32(32768)
    source = (ROOT / "src/speaker/mod.rs").read_text()
    frames = int(re.search(r"const CROP: usize = (\d+);", source)[1])
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        audio.tofile(work / "samples.f32")
        for src, dst, file, inputs in [
            ("segmentation", "segment", "scores", audio[None, None, :]),
            ("embedding", "voice", "embedding", audio[None, :(frames - 1) * 160]),
        ]:
            path = work / (dst + ".onnx")
            shutil.copyfile(CACHE / (src + ".onnx"), path)
            session = ort.InferenceSession(str(path), sess_options=opts, providers=["CPUExecutionProvider"])
            values = session.run(None, {session.get_inputs()[0].name: inputs})[0]
            values.astype("<f4").tofile(work / (file + ".f32"))
        subprocess.run(
            ["cargo", "test", "--locked", "--release", "--lib", "speaker::",
             "--", "--include-ignored", "--nocapture"],
            cwd=ROOT, check=True, env={**os.environ, "SPEAKER_REFERENCE": directory},
        )


if __name__ == "__main__":
    verify()
