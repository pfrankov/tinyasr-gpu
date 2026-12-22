"""Transcribe the two full demo recordings on one CUDA GPU, without references."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

# The same decoded signal is mandatory even if different frontends read the WAVs.
INPUTS = {
    "ru": "71316194f243c064b2fdf2bcce4fb35e4c1ae9cd73d6d272d8a08b70b5183d89",
    "en": "9ca4c454703460c32ec606da32302e960f5aa6c951398b050badcfbafd3ca15a",
}
TINYASR = ("tinyasr", "tinyasr-fast")
CHECKPOINT = "78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69"
WEIGHTS = {
    **dict.fromkeys(TINYASR, CHECKPOINT),
    "whisper-turbo": "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    "whisper-large": "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2",
}


ENGINES = {
    **dict.fromkeys(TINYASR, "WhisperServer"),
    "gigaam": "PyTorch",
    "parakeet": "NeMo",
    "whisper-turbo": "whisper.cpp",
    "whisper-large": "whisper.cpp",
}


def check(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 20):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError(f"Unexpected file: {path}")


def gigaam(folder):
    import numpy as np
    import torch
    from transformers import AutoModel

    # Local HF snapshot, including the official inference code and both heads.
    for filename, sha in {
        "modeling_gigaam.py": "dc0b2b56e98c55dddcce2ec6400ea8df3958883a700c153a869577bcf4f52db8",
        "config.json": "05bc09964ee47e29c1e926ef01d70978e3d686d102f1ca0324067bead88682ca",
        "model.safetensors": "2c38690c38edbd9dfc2190f1a2dacdcfbea2a692078457fc145a6034c031840a",
        "vad.safetensors": "fd8dfeba717992416d7f76689977c4ae9e9cc99737c1853ed625355b9f2bf692",
        "vad_config.json": "a2668614c2e0f8385115b6676c10c4cc02eb105bec4b4982582c56838c4b1141",
        "e2e_tokenizer.model": "f547bcb38e071694ef1ddb25d9d40c86b4ab88cd0b16ab9fd52f27dd52c48e39",
        "raw_tokenizer.model": "dcbe2598d1b374065091832970593a06065d498a43fbb1787de73e180d0556bc",
    }.items():
        check(folder / filename, sha)
    model = AutoModel.from_pretrained(
        str(folder), local_files_only=True, trust_remote_code=True, device="cuda", fp16_encoder=True
    ).eval()
    if not any(p.is_cuda for p in model.parameters()):
        raise ValueError("GigaAM did not load on CUDA")
    module = sys.modules[type(model).__module__]
    original = module.load_audio

    def measure(path, samples):
        # Start at the return of the original file loader, before speech
        # detection. Verify its decoded waveform outside the timed interval.
        loaded = []

        def mark(*args, **kwargs):
            pcm = original(*args, **kwargs)
            loaded.append((pcm, time.perf_counter()))
            return pcm

        module.load_audio = mark
        try:
            text = model.transcribe_longform(str(path))["e2e"].text
            torch.cuda.synchronize()
            end = time.perf_counter()
        finally:
            module.load_audio = original
        ((pcm, start),) = loaded
        if not np.array_equal(pcm.numpy(), samples):
            raise ValueError("GigaAM consumed a different waveform")
        return text, end - start

    return measure


def parakeet(folder):
    import torch
    from nemo.collections.asr.models import ASRModel

    checkpoint = folder / "parakeet-tdt-0.6b-v3.nemo"
    check(checkpoint, "3cbdc85877e668ca7b82d0d56770eb1fac76691f55d6b97545e8d61ca588d10d")
    model = ASRModel.restore_from(str(checkpoint), map_location=torch.device("cuda:0")).eval()
    if not any(p.is_cuda for p in model.parameters()):
        raise ValueError("Parakeet did not load on CUDA")
    # NVIDIA's long-form setting. Fail if the transition introduces or
    # changes a learned parameter, as some earlier NeMo versions did.
    old = {k: v.detach() for k, v in model.named_parameters()}
    model.change_attention_model(self_attention_model="rel_pos_local_attn", att_context_size=[256, 256])
    current = dict(model.named_parameters())
    if old.keys() != current.keys() or any(not torch.equal(v, current[k]) for k, v in old.items()):
        raise ValueError("Long-form configuration changed the checkpoint")
    model.eval()

    def measure(path, samples):
        start = time.perf_counter()
        text = model.transcribe([samples])[0].text
        torch.cuda.synchronize()
        return text, time.perf_counter() - start

    return measure


def python_runs(measure, path):
    import numpy as np
    import torch

    pcm = np.fromfile(path, dtype="<f4", offset=58)
    for _ in range(4):
        torch.cuda.synchronize()
        text, seconds = measure(path, pcm)
        yield text, seconds * 1000, torch.cuda.get_device_name(0), None


def tinyasr_runs(args, lang, wav):
    cmd = [args.exe, args.checkpoint, lang, args.model, "3", wav]
    rows = subprocess.check_output(cmd, encoding="utf-8").splitlines()
    info, *passes = map(json.loads, rows)
    samples = hashlib.sha256()
    with wav.open("rb") as audio:
        audio.seek(58)
        while block := audio.read(1 << 20):
            samples.update(block)
    if (
        info["model"] != args.model
        or info["engine"] != ENGINES[args.model]
        or info["language"] != lang
        or info["weights"] != CHECKPOINT
        or not info["device"].startswith("CUDA · ")
    ):
        raise ValueError("Unexpected native engine, language, checkpoint or GPU")
    for i, row in enumerate(passes):
        text = row["text"]
        if (
            row["run"] != i
            or not 0 < row["model_ms"] <= row["ms"]
            or row["samples"] != 57_600_000
            or row["audio"] != INPUTS[lang]
            or row["pcm"] != samples.hexdigest()
            or row["transcript"] != hashlib.sha256(text.encode()).hexdigest()
            or row["transcript"] != passes[0]["transcript"]
            or row["segments"] < 1
        ):
            raise ValueError("Incomplete or inconsistent native recording")
        yield text, row["ms"], info["device"].removeprefix("CUDA · "), row["model_ms"]


def whisper_runs(args, lang, wav):
    # One load, four complete independent inputs, default CLI decoding.
    cmd = [args.exe, "-m", args.checkpoint, "-l", lang, "-otxt", "-oj"]
    for i in range(4):
        cmd.extend(["-f", wav, "-of", args.output / f"{lang}-{i}"])
    log = args.output / f"{lang}.log"
    with log.open("wb") as f:
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=f)
    diagnostics = log.read_text(encoding="utf-8", errors="replace")
    gpu = re.search(r"Device 0:\s*(.*?),\s*compute capability", diagnostics)
    if not gpu or "using CUDA0 backend" not in diagnostics or "failed to initialize" in diagnostics:
        raise ValueError(f"Check CUDA device in {log}")
    for i, ms in enumerate(re.findall(r"IVTT_MS ([\d.]+) SAMPLES 57600000\b", diagnostics)):
        stem = args.output / f"{lang}-{i}"
        stem.with_suffix(".json").rename(stem.with_suffix(".whisper.json"))
        yield stem.with_suffix(".txt").read_text(encoding="utf-8"), float(ms), gpu.group(1), None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", choices=["gigaam", "parakeet", *WEIGHTS])
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--exe", type=Path, help="Path to the WhisperServer example or instrumented whisper-cli")
    args = parser.parse_args()
    if bool(args.exe) != (args.model in WEIGHTS):
        parser.error("--exe is required only for TinyASR and whisper.cpp")
    args.output.mkdir()
    if args.exe:
        args.exe = args.exe.resolve(strict=True)
        check(args.checkpoint, WEIGHTS[args.model])
        measure = tinyasr_runs if args.model in TINYASR else whisper_runs
    else:
        measure = (gigaam if args.model == "gigaam" else parakeet)(args.checkpoint)
    for lang, digest in INPUTS.items():
        path = args.inputs / f"{lang}.wav"
        check(path, digest)
        runs = measure(args, lang, path) if args.exe else python_runs(measure, path)
        for run, (text, ms, gpu, model_ms) in zip(range(4), runs, strict=True):
            if not text.strip() or not 0 < ms < float("inf"):
                raise ValueError("Empty transcript or invalid timer")
            row = {
                "model": args.model,
                "language": lang,
                "run": run,
                "warmup": run == 0,
                "gpu": gpu,
                "backend": "cuda",
                "engine": ENGINES[args.model],
                "wav": digest,
                "ms": ms,
                "transcript": hashlib.sha256(text.encode()).hexdigest(),
            }
            if model_ms is not None:
                row["model_ms"] = model_ms
            print(json.dumps(row), flush=True)
            stem = args.output / f"{lang}-{run}"
            stem.with_suffix(".json").write_text(json.dumps(row) + "\n", encoding="utf-8")
            stem.with_suffix(".txt").write_bytes(text.encode())


if __name__ == "__main__":
    main()
