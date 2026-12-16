"""Accumulate only the nonzero bands of the original FP32 mel filter."""

import torch
import triton
import triton.language as tl


@triton.jit
def _sparse(x, first, weights, y, rows, m: tl.constexpr):
    row = tl.program_id(0) * m + tl.arange(0, m)
    band = tl.arange(0, 128)
    start = tl.load(first + band, band < 80, other=0)
    acc = tl.full([m, 128], 0.0, tl.float32)
    for k in tl.static_range(16):
        w = tl.load(weights + 80 * k + band, band < 80, other=0.0)
        idx = tl.minimum(start + k, 255)
        loc = 2 * (row[:, None] * 257 + idx[None, :])
        ok = (row[:, None] < rows) & (w[None, :] != 0)
        re = tl.load(x + loc, ok, other=0.0)
        im = tl.load(x + loc + 1, ok, other=0.0)
        a = re * re + im * im
        acc = tl.fma(a, w[None, :] + tl.full([m, 128], 0.0, tl.float32), acc)
    z = tl.log(tl.maximum(acc, 0.00000011920928955078125))
    tl.store(y + row[:, None] * 80 + band[None, :], z, (row[:, None] < rows) & (band[None, :] < 80))


def prepare(mel):
    first = torch.argmax((mel > 0).int(), dim=0).int()
    assert int(torch.count_nonzero(mel, dim=0).max()) <= 16
    ix = (torch.arange(16, device=mel.device)[:, None] + first[None, :]).clamp_max(255)
    w = mel.gather(0, ix).contiguous()
    return first, w


def sparse(spec, p, m):
    b, t, f = spec.shape
    assert f == 257 and spec.is_contiguous()
    out = torch.empty((b, t, 80), dtype=torch.float16, device=spec.device)
    _sparse[(triton.cdiv(b * t, m),)](spec.real, *p, out, b * t, m, enable_fp_fusion=False)
    return out
