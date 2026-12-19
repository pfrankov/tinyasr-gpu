"""One causal greedy pass, no utterance/reset heuristic and no second pass."""

import torch

from .decoder import Decoder
from .packets import WINDOW, BufferedStream
from .stream_encoder import OnlineEncoder


class OnlineTDT(Decoder):
    def block(self):
        ids, done = super().block()
        # Pack in the graph so one device-to-host transfer returns the
        # whole replay, including the flag that decides whether to repeat.
        flat = torch.empty(self.batch * self.steps + 1, dtype=ids.dtype, device=ids.device)
        flat[:-1].view_as(ids).copy_(ids)
        flat[-1].copy_(done)
        return flat, done

    def consume(self):
        out = []
        for _ in range(5):  # 8 frames, at most 5 zero-duration emissions each
            self.graph.replay()
            flat = self.ids.cpu()
            out.append(flat[:-1].view(self.batch, self.steps))
            if flat[-1].item():
                break
        else:
            raise RuntimeError("No progress in streaming TDT")
        self.state[0].sub_(8)
        return (out[0] if len(out) == 1 else torch.cat(out, dim=1)).tolist()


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
        self.decoder.lens.fill_(self.decoder.max_frames)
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
