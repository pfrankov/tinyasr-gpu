"""Fused per-step GPU operations. No pruning of active hypotheses or token classes."""

import torch
import torch.nn.functional as F
import triton
import triton.language as tl
from triton.language.extra.cuda import libdevice


@triton.jit
def _sigmoid(a):
    ones = tl.full([512], 1.0, tl.float32)
    return tl.div_rn(ones, ones + libdevice.exp(-a))


@triton.jit
def _join(ep, y, t, z, max_frames: tl.constexpr):
    row = tl.program_id(0)
    frame = tl.minimum(tl.load(t + row).to(tl.int32), max_frames - 1)
    j = tl.arange(0, 512)
    v = tl.load(ep + (row * max_frames + frame) * 512 + j)
    off = row * 512 + j
    u = tl.load(y + off)
    tl.store(z + off, libdevice.tanh((u + v).to(tl.float32)))


@triton.jit
def _step(logits, lengths, t, runs, prev, old, ids):
    row = tl.program_id(0)
    offset = row * 2088
    j = tl.arange(0, 2048)
    a = tl.load(logits + offset + j)
    # The final 32 tokens are part of the Russian vocabulary.
    b = tl.load(logits + offset + 2048 + tl.arange(0, 32))
    a_val, a_idx = tl.max(a, 0, return_indices=True)
    b_val, b_idx = tl.max(b, 0, return_indices=True)
    tok = tl.where(a_val >= b_val, a_idx, 2048 + b_idx)
    frame = tl.load(t + row).to(tl.int32)
    active = frame < tl.load(lengths + row)
    tok = tl.where(active, tok, 0)
    k = tl.arange(0, 8)
    dur = tl.load(
        logits + offset + 2080 + k, (k < 5) & ((k != 0) | (tok != 0)), other=-float("inf")
    )
    d = tl.argmax(dur, 0)
    run = tl.where(d == 0, tl.load(runs + row).to(tl.int32) + 1, 0)
    p = tl.load(prev + row)
    # Online decoding carries overshoot into the next packet.
    tl.store(t + row, frame + tl.where(run >= 5, 1, d), active)
    tl.store(runs + row, tl.where(run >= 5, 0, run))
    tl.store(old + row, p)
    tl.store(prev + row, tl.where(tok != 0, tok, p))
    tl.store(ids + row, tok)


@triton.jit
def _ls(hh, ih, ids, old, h, c, u, v, conv):
    row = tl.program_id(0)
    i = tl.arange(0, 512)
    token = tl.load(ids + row).to(tl.int32)
    previous = tl.load(old + row).to(tl.int32)
    inp = token * 2048 + i
    out = row * 2048 + i
    gate_i = (tl.load(hh + out) + tl.load(ih + inp)).to(tl.float32)
    gate_f = (tl.load(hh + out + 512) + tl.load(ih + inp + 512)).to(tl.float32)
    gate_g = (tl.load(hh + out + 1024) + tl.load(ih + inp + 1024)).to(tl.float32)
    gate_o = (tl.load(hh + out + 1536) + tl.load(ih + inp + 1536)).to(tl.float32)
    k = row * 512 + i
    a = _sigmoid(gate_f).to(tl.float16) * tl.load(c + k)
    b = _sigmoid(gate_i).to(tl.float16) * libdevice.tanh(gate_g).to(tl.float16)
    cell = a + b
    state = _sigmoid(gate_o).to(tl.float16) * libdevice.tanh(cell.to(tl.float32)).to(tl.float16)
    value = tl.load(u + previous * 512 + i) + tl.load(v + token * 512 + i)
    tl.store(conv + k, tl.maximum(value, 0.0))
    tl.store(c + k, cell, token != 0)
    tl.store(h + k, state, token != 0)


@triton.jit
def _commit(next_y, ids, y):
    row = tl.program_id(0)
    if tl.load(ids + row) != 0:
        k = row * 512 + tl.arange(0, 512)
        tl.store(y + k, tl.load(next_y + k))


def block(self):
    t, run, prev, h, c, y = self.state
    grid = (self.batch,)
    z = torch.empty_like(y)
    old = torch.empty_like(prev)
    conv = torch.empty_like(y)
    tokens = torch.empty((self.steps, self.batch), device=self.device, dtype=torch.int32)
    assert self.out_w.size(0) == 2088
    for ids in tokens.unbind(0):
        _join[grid](self.ep, y, t, z, self.max_frames)
        logits = F.linear(z, self.out_w, self.out_b)
        _step[grid](logits, self.lens, t, run, prev, old, ids, num_warps=4)
        hh = F.linear(h, self.hh)
        _ls[grid](hh, self.ih, ids, old, h, c, *self.conv, conv, enable_fp_fusion=False)
        conv.add_(F.linear(h, self.proj))
        _commit[grid](self.enc.linear(conv, "joiner.decoder_proj"), ids, y)
    return tokens.T, (t >= self.lens).all()
