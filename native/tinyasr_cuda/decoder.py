"""Duration-aware greedy decoder for en-ru-uk. No silent truncation."""

import torch
import torch.nn.functional as F


class Decoder:
    def __init__(self, encoder, batch, max_frames=1024, steps=16):
        self.enc = encoder
        self.device = encoder.device
        self.batch = batch
        self.max_frames = max_frames
        self.steps = steps
        self.w = encoder.w
        self.graph = None
        self.prepare()

    def prepare(self):
        w = self.w
        embed = w["decoder.embedding.weight"]
        c = self.enc.cfg
        assert "joiner.duration_linear.weight" in w
        assert "decoder.lstm.weight_ih_l0" in w and "lang_dec.weight" not in w
        assert c["blank"] == 0 and c["shared"] == 32 and c["lang_size"] == 1024
        forbidden = set(self.enc.meta.get("lang.2.own", ""))
        ids = [
            i
            for i in range(c["shared"] + 2 * c["lang_size"])
            if not forbidden.intersection(self.enc.pieces[i])
        ]
        assert ids == list(range(2080))
        out = w["joiner.output_linear.weight"][: len(ids)]
        bias = w["joiner.output_linear.bias"][: len(ids)]
        self.out_w = F.pad(torch.cat([out, w["joiner.duration_linear.weight"]]), (0, 0, 0, 3))
        self.out_b = F.pad(torch.cat([bias, w["joiner.duration_linear.bias"]]), (0, 3))
        conv = w["decoder.conv.weight"].view(-1, 4, 4, 2)
        emb = embed.view(embed.shape[0], -1, 4)
        self.conv = [
            torch.einsum("ngi,goi->ngo", emb, conv[:, :, :, i]).reshape_as(embed).contiguous()
            for i in range(2)
        ]
        base = "decoder.lstm."
        self.ih = F.linear(
            embed, w[base + "weight_ih_l0"], w[base + "bias_ih_l0"] + w[base + "bias_hh_l0"]
        )
        self.hh = w[base + "weight_hh_l0"]
        self.proj = w["decoder.lstm_proj.weight"] * w["decoder.lstm_gate_m.g"]
        self.index = torch.arange(self.batch, device=self.device)
        self.ep = torch.zeros(
            (self.batch, self.max_frames, 512), dtype=embed.dtype, device=self.device
        )
        self.lens = torch.ones_like(self.index)
        self.reset_buffers()

    def reset_buffers(self):
        blank = torch.zeros_like(self.index)
        z = self.ep[:, 0].clone().zero_()
        h, c, y = self.next_context(blank, blank, z, z)
        self.state = [blank.clone(), blank.clone(), blank.clone(), h, c, y]

    def next_context(self, prev, token, h, c):
        gates = F.linear(h, self.hh) + self.ih.index_select(0, token)
        i, f, g, o = gates.chunk(4, dim=-1)
        c = f.sigmoid() * c + i.sigmoid() * g.tanh()
        h = o.sigmoid() * c.tanh()
        y = (self.conv[0].index_select(0, prev) + self.conv[1].index_select(0, token)).relu_()
        y += F.linear(h, self.proj)
        return h, c, self.enc.linear(y, "joiner.decoder_proj")

    def block(self):
        from .fast_decode import block

        return block(self)

    def capture(self):
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            for _ in range(2):
                self.block()
        torch.cuda.current_stream().wait_stream(stream)
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, stream=stream):
            self.ids, self.done = self.block()
        self.init = [v.clone() for v in self.state]
        self.init[0].zero_()
        self.init[1].zero_()
        self.init[2].zero_()
        z = self.ep[:, 0].clone().zero_()
        self.init[3:] = self.next_context(self.init[2], self.init[2], z, z)

    def decode(self, ep, lengths):
        n, t, _ = ep.shape
        assert n <= self.batch and t <= self.max_frames
        if self.graph is None:
            self.capture()
        self.ep[:n, :t].copy_(ep)
        self.lens.zero_()
        self.lens[:n].copy_(lengths)
        for buf, src in zip(self.state, self.init):
            buf.copy_(src)
        out = []
        for _ in range((5 * t + self.steps - 1) // self.steps):
            self.graph.replay()
            out.append(self.ids[:n].clone())
            if self.done.item():
                break
        else:
            raise RuntimeError("incomplete TDT decode")
        tokens = torch.cat(out, dim=1).cpu().tolist()
        return [self.text(row) for row in tokens]

    def text(self, tokens):
        parts = (self.enc.pieces[i] for i in tokens if i != 0 and i != 12)
        return "".join(parts).replace("▁", " ").strip()
