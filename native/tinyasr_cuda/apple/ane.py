"""Fixed-shape Core ML convolutional embedding, pipelined with the Metal encoder."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import coremltools as ct
import mlx.core as mx
import numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types

NE_DEVICE = "MLNeuralEngineComputeDevice"


def _swoosh(x, left=False):
    a = mb.sub(x=x, y=np.float16(4.0 if left else 1.0))
    correction = mb.add(
        x=mb.mul(x=x, y=np.float16(0.08)), y=np.float16(0.035 if left else 0.3132617)
    )
    # Avoid clipping large positive softplus arguments in the ANE implementation.
    negative = mb.mul(x=mb.abs(x=a), y=np.float16(-1.0))
    soft = mb.add(x=mb.relu(x=a), y=mb.softplus(x=negative))
    return mb.sub(x=soft, y=correction)


def program(w, b, t):
    """Time occupies the contiguous axis, including across the 1x1 projection."""

    def conv(x, key, pad, strides=(1, 1), groups=1):
        return mb.conv(
            x=x,
            weight=w[key + ".weight"].transpose(0, 1, 3, 2),
            bias=w[key + ".bias"],
            pad_type="custom",
            pad=pad,
            strides=list(strides),
            groups=groups,
        )

    @mb.program(
        input_specs=[
            mb.TensorSpec(shape=(b, 1, 80, 2 * t + 7), dtype=types.fp16),
            mb.TensorSpec(shape=(b, 1, 1, t), dtype=types.fp16),
        ],
        opset_version=ct.target.macOS15,
    )
    def graph(features, valid):
        x = _swoosh(conv(features, "encoder_embed.conv.0", [1, 1, 0, 0]))
        x = _swoosh(conv(x, "encoder_embed.conv.4", [0] * 4, (2, 2)))
        x = _swoosh(conv(x, "encoder_embed.conv.7", [0] * 4, (2, 1)))
        x = mb.mul(x=x, y=valid)
        p = "encoder_embed.convnext."
        h = conv(x, p + "depthwise_conv", [3] * 4, groups=128)
        h = _swoosh(conv(h, p + "pointwise_conv1", [0] * 4), True)
        y = mb.add(x=x, y=conv(h, p + "pointwise_conv2", [0] * 4))
        y = mb.reshape(x=y, shape=[b, 2432, 1, t])
        return mb.conv(
            x=y,
            weight=w["encoder_embed.out.weight"].reshape(192, 2432, 1, 1),
            bias=w["encoder_embed.out.bias"],
            name="embedding",
        )

    return graph


def placement(model):
    return inspect_plan(model.get_compiled_model_path())


def inspect_plan(path):
    plan = ct.models.compute_plan.MLComputePlan.load_from_path(
        path, compute_units=ct.ComputeUnit.CPU_AND_NE
    )
    ops = plan.model_structure.program.functions["main"].block.operations
    preferred = Counter()
    ne_convs = 0
    for op in ops:
        if op.operator_name == "const":
            continue
        usage = plan.get_compute_device_usage_for_mlprogram_operation(op)
        target = type(usage.preferred_compute_device).__name__ if usage else "unknown"
        preferred[target] += 1
        if op.operator_name.split(".")[-1] == "conv" and target == NE_DEVICE:
            ne_convs += 1
    if not ne_convs:
        raise RuntimeError(f"No convolution prefers the Neural Engine on this Mac: {preferred}")
    return dict(preferred), ne_convs


class Embedding:
    def __init__(self, params, batch, t):
        self.t, self.batch = t, batch
        self.model = ct.convert(
            program(params, batch, t),
            source="milinternal",
            convert_to="mlprogram",
            minimum_deployment_target=ct.target.macOS15,
            compute_units=ct.ComputeUnit.CPU_AND_NE,
        )
        self.plan, self.ne_convs = placement(self.model)

    def description(self):
        return {
            "stage": "convolutional_embedding",
            "compute_units": "CPU_AND_NE",
            "preferred_operations": self.plan,
            "ne_preferred_convolutions": self.ne_convs,
            "time_rows": self.t,
            "batch": self.batch,
        }


class Frontend(Embedding):
    def __init__(self, params, chunk):
        super().__init__(params, batch=1, t=((chunk * 50 + 31) // 32) * 32)

    def evaluate(self, features, lengths):
        n = features.shape[0]
        if features.shape[-1] > 2 * self.t + 7:
            raise ValueError("Clip exceeds the compiled embedding size")
        t = (features.shape[-1] - 7) // 2
        data = np.zeros((1, 1, 80, 2 * self.t + 7), dtype="f2")
        out = np.empty((n, t, 192), dtype="f2")
        width = np.arange(self.t)
        mask = np.empty((1, 1, 1, self.t), dtype="f2")
        for i in range(n):
            data[0, 0, :, : features.shape[-1]] = features[i]
            mask[0, 0, 0] = width < lengths[i]
            result = self.model.predict({"features": data, "valid": mask})["embedding"]
            out[i] = result[0, :, 0, :t].T
        return out

    def run(self, encoder, parts):
        # MLX queues are driven by the caller. Only Core ML runs on the worker.
        tasks = []
        for _, pcm, lengths in parts:
            feats = mx.contiguous(encoder.feats(pcm, lengths).transpose(0, 2, 1))
            lens = ((lengths + 80) // 160 - 7) // 2
            mx.async_eval(feats, lens)
            tasks.append((feats, lens))
        with ThreadPoolExecutor(max_workers=1) as executor:
            pending = [
                (executor.submit(self.evaluate, np.asarray(f), np.asarray(l)), l) for f, l in tasks
            ]
            for job, lens in pending:
                features = mx.array(job.result())
                y, ls = encoder.encode(features, lens)
                mx.async_eval(y, ls)
                yield y, ls


class OnlineFrontend(Embedding):
    """Recreate three rows of left context from six log-mel frames.

    Input windows advance by 32 features. Features 26 through 31 precede
    the next window, so the 2:1 convolution re-creates its left halo.
    """

    def __init__(self, params, batch):
        super().__init__(params, batch, t=32)
        self.data = np.zeros((batch, 1, 80, 2 * self.t + 7), dtype="f2")
        self.mask = np.zeros((batch, 1, 1, self.t), dtype="f2")
        self.reset()

    def reset(self):
        self.data.fill(0)
        self.mask.fill(0)
        self.mask[:, :, :, 3:22] = 1

    def __call__(self, features):
        self.data[:, 0, :, 6:51] = np.asarray(features).transpose(0, 2, 1)
        result = self.model.predict({"features": self.data, "valid": self.mask})
        self.data[:, :, :, :6] = self.data[:, :, :, 32:38]
        self.mask[:, :, :, :3] = 1
        return mx.array(result["embedding"][:, :, 0, 3:19].transpose(0, 2, 1), dtype=mx.float16)
