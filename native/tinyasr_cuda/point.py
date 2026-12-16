"""Fuse both ConvNeXt pointwise projections, Swoosh-L and the residual connection."""

import torch
import triton
import triton.language as tl


@triton.jit
def _convnext(h, x, w1, b1, w2, b2, y, rows, tm: tl.constexpr, tn: tl.constexpr):
    i = tl.program_id(0) * tm + tl.arange(0, tm)
    j = tl.arange(0, 128)
    idx = i[:, None] * 128 + j[None, :]
    inp = tl.load(h + idx, i[:, None] < rows, other=0.0)
    acc = tl.zeros([tm, 128], dtype=tl.float32)
    for k in tl.static_range(0, 384, tn):
        p = k + tl.arange(0, tn)
        w = tl.load(w1 + p[None, :] * 128 + j[:, None])
        z = (tl.dot(inp, w).to(tl.float16) + tl.load(b1 + p)[None, :]).to(tl.float32)
        u = z - 4.0
        a = tl.maximum(u, 0.0) + tl.log(1.0 + tl.exp(-tl.abs(u))) - 0.08 * z - 0.035
        r = tl.load(w2 + j[None, :] * 384 + p[:, None])
        acc = tl.dot(a.to(tl.float16), r, acc)
    result = (acc + tl.load(b2 + j)[None, :].to(tl.float32)).to(tl.float16)
    result += tl.load(x + idx, i[:, None] < rows, other=0.0)
    tl.store(y + idx, result, i[:, None] < rows)


def pw(x, h, params, m=32, n=32, w=4):
    assert x.is_contiguous() and h.is_contiguous() and h.size(-1) == 128
    y = torch.empty_like(h)
    rows = h.numel() // 128
    _convnext[(triton.cdiv(rows, m),)](h, x, *params, y, rows, m, n, num_warps=w)
    return y
