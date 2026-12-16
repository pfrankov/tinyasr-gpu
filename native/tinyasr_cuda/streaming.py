"""One causal greedy pass, no utterance/reset heuristic and no second pass."""

import torch
import torch.nn.functional as F

from .decoder import Decoder
from .packets import WINDOW, BufferedStream
from .stream_encoder import OnlineEncoder


class OnlineTDT(Decoder):
    def block(self):
        t, run, prev, h, c, y = self.state
        result = []
        for _ in range(self.steps):
            active = t < 8
            v = self.ep[self.index, t.clamp_max(7)]
            logits = F.linear((v + y).tanh(), self.out_w, self.out_b)
            token = torch.where(active, logits[:, :2080].argmax(1), 0)
            emit = token != 0
            d = logits[:, 2080:2085]
            duration = torch.where(emit, d.argmax(1), d[:, 1:].argmax(1) + 1)
            result.append(token)
            run = torch.where(duration == 0, run + 1, 0)
            t = t + torch.where(active, torch.where(run >= 5, 1, duration), 0)
            run = torch.where(run >= 5, 0, run)
            h1, c1, y1 = self.next_context(prev, token, h, c)
            prev = torch.where(emit, token, prev)
            mask = emit[:, None]
            h = torch.where(mask, h1, h)
            c = torch.where(mask, c1, c)
            y = torch.where(mask, y1, y)
        for buf, src in zip(self.state, [t, run, prev, h, c, y]):
            buf.copy_(src)
        return torch.stack(result, 1), (t >= 8).all()

    def consume(self):
        out = []
        for _ in range(5):  # 8 frames, at most 5 zero-duration emissions each
            self.graph.replay()
            out.append(self.ids.clone())
            if self.done.item():
                break
        else:
            raise RuntimeError("No progress in streaming TDT")
        self.state[0].sub_(8)
        return torch.cat(out, dim=1).cpu().tolist()


class Stream(BufferedStream):
    synchronize = staticmethod(torch.cuda.synchronize)

    @torch.inference_mode()
    def __init__(self, path, batch=1):
        if not 1 <= batch <= 256:
            raise ValueError("Expected 1–256 simultaneous streams")
        torch.set_num_threads(1)
        self.batch = batch
        self.model = OnlineEncoder(path, batch)
        self.decoder = OnlineTDT(self.model, batch, max_frames=8, steps=8)
        self.pcm = torch.zeros((batch, WINDOW), device="cuda")
        self.saved = []
        self.decoder.capture()
        self.make_graph()
        self.reset()

    def make_graph(self):
        stream = torch.cuda.Stream()
        stream.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(stream):
            for _ in range(2):
                self.decoder.ep.copy_(self.model.push(self.pcm))
        torch.cuda.current_stream().wait_stream(stream)
        self.encoder_graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.encoder_graph, stream=stream):
            self.decoder.ep.copy_(self.model.push(self.pcm))

    @torch.inference_mode()
    def reset(self):
        self.model.clear()
        for dst, src in zip(self.decoder.state, self.decoder.init):
            dst.copy_(src)
        self.reset_input()

    @torch.inference_mode()
    def step(self, pcm):
        self.pcm.copy_(torch.from_numpy(pcm))
        self.encoder_graph.replay()
        sequences = self.decoder.consume()
        self.frames += 1
        return [
            "".join(self.model.pieces[i] for i in row if i not in (0, 12)).replace("▁", " ")
            for row in sequences
        ]
