"""Fuse the two Zipformer depthwise convolutions and the edge correction."""

import torch
import triton
import triton.language as tl


@triton.jit
def _dw(
    x,
    out,
    lens,
    causal,
    center,
    b1,
    b2,
    scale,
    t,
    d: tl.constexpr,
    k: tl.constexpr,
    rt: tl.constexpr,
    rd: tl.constexpr,
):
    b = tl.program_id(2)
    i = tl.program_id(0) * rt + tl.arange(0, rt)
    j = tl.program_id(1) * rd + tl.arange(0, rd)
    length = tl.load(lens + b).to(tl.int32)
    half = k // 2
    acc1 = tl.full((rt, rd), 0.0, tl.float32) + tl.load(b1 + j)[None, :]
    acc2 = tl.full((rt, rd), 0.0, tl.float32) + tl.load(b2 + j)[None, :]
    for q in tl.static_range(0, k):
        s = i + q - half
        gate = tl.load(
            x + (b * t + s[:, None]) * d + j[None, :],
            (s[:, None] >= 0) & (s[:, None] < length),
            other=0.0,
        ).to(tl.float32)
        if q <= half:
            cw = tl.load(causal + q * d + j).to(tl.float32)
            acc1 += gate * cw[None, :]
        w = tl.load(center + q * d + j).to(tl.float32)
        acc2 += gate * w[None, :]
    left = tl.load(scale + i[:, None] * d + j[None, :], i[:, None] < k, other=0.0)
    r = i + k - length
    right = tl.load(
        scale + (k + r[:, None]) * d + j[None, :], (r[:, None] >= 0) & (r[:, None] < k), other=0.0
    )
    y = acc1 + acc2 * (1.0 + left.to(tl.float32) + right.to(tl.float32))
    y = tl.maximum(y - 1.0, 0.0) + tl.log(1.0 + tl.exp(-tl.abs(y - 1.0))) - 0.08 * y - 0.3132617
    tl.store(out + (b * t + i[:, None]) * d + j[None, :], y, i[:, None] < t)


def prepare(weights):
    result = {}
    for key in weights:
        if not key.endswith(".depthwise_conv.chunkwise_conv_scale"):
            continue
        p = key.removesuffix("chunkwise_conv_scale")
        c = weights[p + "causal_conv.weight"].squeeze(1).T.contiguous()
        m = weights[p + "chunkwise_conv.weight"].squeeze(1).T.contiguous()
        scale = weights[key].transpose(1, 2).contiguous()
        result[p] = (
            c,
            m,
            weights[p + "causal_conv.bias"],
            weights[p + "chunkwise_conv.bias"],
            scale,
        )
    return result


def depthwise(x, lengths, p):
    b, t, d = x.shape
    k = p[1].size(0)
    assert d % 64 == 0 and x.is_contiguous() and lengths.is_contiguous()
    out = torch.empty_like(x)
    _dw[(triton.cdiv(t, 8), d // 64, b)](x, out, lengths, *p, t, d, k, 8, 64, num_warps=4)
    return out


@triton.jit
def _swoosh(x, n, left: tl.constexpr, b: tl.constexpr):
    i = tl.program_id(0) * b + tl.arange(0, b)
    y = tl.load(x + i, i < n, other=0.0).to(tl.float32)
    if left:
        u = y - 4.0
        z = 0.035
    else:
        u = y - 1.0
        z = 0.3132617
    y = tl.maximum(u, 0.0) + tl.log(1.0 + tl.exp(-tl.abs(u))) - 0.08 * y - z
    tl.store(x + i, y, i < n)


def swoosh(x, left):
    assert x.is_contiguous() or x.is_contiguous(memory_format=torch.channels_last)
    _swoosh[(triton.cdiv(x.numel(), 1024),)](x, x.numel(), left, 1024)
    return x


@triton.jit
def _attention(scores, pq, pos, lens, t, heads: tl.constexpr, block: tl.constexpr):
    row = tl.program_id(0)
    i = row % t
    b = row // (heads * t)
    head = row // t % heads
    limit = tl.load(lens + b).to(tl.int32)
    col = tl.arange(0, block)
    ok = col < t
    base = (b * t + i) * heads * 68 + head * 4
    idx = 2047 - i + col
    v = tl.load(scores + row * t + col, ok, other=0.0).to(tl.float32)
    for k in tl.static_range(0, 4):
        q = tl.load(pq + base + k).to(tl.float32)
        r = tl.load(pos + (4 * head + k) * 4095 + idx, ok, other=0.0).to(tl.float32)
        v += r * q
    v = tl.where(col < limit, v, -float("inf"))
    x = tl.exp(v - tl.max(v, axis=0))
    tl.store(scores + row * t + col, x / tl.sum(x, axis=0), ok)


def attention(scores, pq, pos, lens):
    b, h, t, t2 = scores.shape
    assert t == t2 and scores.is_contiguous() and pq.stride(1) == h * 68
    n = triton.next_power_of_2(t)
    _attention[(b * h * t,)](scores, pq, pos, lens, t, h, n, num_warps=4 if n >= 512 else 1)
    return scores


@triton.jit
def _norm(x, bias, scale, out, d: tl.constexpr, block: tl.constexpr):
    row = tl.program_id(0)
    j = tl.arange(0, block)
    v = tl.load(x + row * d + j, j < d, other=0.0).to(tl.float32)
    w = tl.load(bias + j, j < d, other=0.0).to(tl.float32)
    delta = v - w
    m = tl.sum(delta * delta, axis=0) / d
    y = v * (tl.load(scale) / tl.sqrt(m))
    tl.store(out + row * d + j, y, j < d)


def norm(x, bias, scale):
    assert x.is_contiguous()
    d = x.shape[-1]
    y = torch.empty_like(x)
    _norm[(x.numel() // d,)](x, bias, scale, y, d, triton.next_power_of_2(d), num_warps=2)
    return y


@triton.jit
def _frames(pcm, lengths, window, out, t, n):
    row = tl.program_id(0)
    b = row // t
    length = tl.load(lengths + b).to(tl.int32)
    j = tl.arange(0, 512)
    idx = row % t * 160 - 120 + j
    k = tl.maximum(idx, -idx - 1)
    k = tl.maximum(0, tl.minimum(k, 2 * length - 1 - k))
    x = tl.load(pcm + b * n + k, j < 400, other=0.0)
    mean = tl.sum(x, axis=0) / 400.0
    p = tl.where(j == 0, idx, idx - 1)
    p = tl.maximum(p, -p - 1)
    p = tl.maximum(0, tl.minimum(p, 2 * length - 1 - p))
    prev = tl.load(pcm + b * n + p, j < 400, other=0.0)
    w = tl.load(window + j, j < 400, other=0.0)
    v = ((x - mean) - 0.97 * (prev - mean)) * w
    tl.store(out + row * 512 + j, v)


def frames(pcm, lengths, window):
    assert pcm.is_contiguous() and pcm.dtype == torch.float32
    b, n = pcm.shape
    t = (n + 80) // 160
    x = torch.empty((b, t, 512), dtype=torch.float32, device=pcm.device)
    _frames[(b * t,)](pcm, lengths, window, x, t, n)
    return x
