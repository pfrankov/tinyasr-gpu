"""Fuse the embedding bias, Swoosh-R and invalid-frame masking in NHWC order."""

import torch
import triton
import triton.language as tl


@triton.jit
def _activate(x, bias, lens, n, t, channels: tl.constexpr, mask: tl.constexpr, block: tl.constexpr):
    idx = tl.program_id(0) * block + tl.arange(0, block)
    raw = tl.load(x + idx, idx < n, other=0.0)
    offset = tl.load(bias + idx % channels)
    z = (raw + offset).to(tl.float32)
    u = z - 1.0
    c = 0.3132617
    a = tl.maximum(u, 0.0) + tl.log(1.0 + tl.exp(-tl.abs(u))) - 0.08 * z - c
    if mask:
        row = idx // (19 * 128)
        length = tl.load(lens + row // t, idx < n, other=0)
        a = tl.where(row % t < length, a, 0.0)
    tl.store(x + idx, a, idx < n)


def activate(x, bias, lens, mask=False):
    assert x.is_contiguous(memory_format=torch.channels_last)
    n = x.numel()
    _activate[(triton.cdiv(n, 1024),)](x, bias, lens, n, x.size(2), bias.numel(), mask, 1024)
    return x


def front(e, x, lens):
    import torch.nn.functional as F

    x = x.unsqueeze(1)
    for i, st, pad in [(0, 1, (0, 1)), (4, 2, 0), (7, (1, 2), 0)]:
        k = "encoder_embed.conv." + str(i)
        if i == 0:
            from .ops import swoosh

            x = swoosh(
                F.conv2d(x, e.w[k + ".weight"], e.w[k + ".bias"], stride=st, padding=pad), False
            )
            continue
        x = F.conv2d(x, e.w[k + ".weight"], stride=st, padding=pad)
        x = activate(x, e.w[k + ".bias"], lens, i == 7)
    return x
