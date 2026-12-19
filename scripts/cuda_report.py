"""Record the exact installed code, inputs and CUDA runtime outside measured work."""

from pathlib import Path

from tinyasr_cuda import backend
from tinyasr_cuda.benchmark import environment
from tinyasr_cuda.corpus import audio_digest, verify
from tinyasr_cuda.download import digest


def describe(model, corpora):
    info = environment("cuda", None)
    if digest(model) != info["model_sha256"]:
        raise ValueError("Expected the pinned TinyASR checkpoint")
    installed = Path(backend.__file__).resolve().parent
    info["source_sha256"] = {p.name: digest(p) for p in sorted(installed.glob("*.py"))}
    info["corpora"] = {}
    for path in corpora:
        data = verify(path)
        if not data["dataset"].startswith("fleurs-"):
            raise ValueError("Use a prepared FLEURS split")
        info["corpora"][path.name] = {
            "revision": data["revision"],
            "audio_sha256": audio_digest(data),
            "references_sha256": data["references_sha256"],
        }
    return info
