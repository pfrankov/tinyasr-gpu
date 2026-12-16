"""Duration-aware Russian greedy TDT. Score all classes at every active step."""

import mlx.core as mx

from .kernels import kernel

# Metal fast tanh can produce NaN for large logits and LSTM gates. Saturate
# at +/-10, where the exact result already rounds to +/-1 in FP16.
_join = kernel(
    "join",
    ["ep", "time_idx", "y"],
    r"""
    uint row=thread_position_in_grid.y, col=thread_position_in_grid.x;
    uint t=ep_shape[1];
    uint offset=(row*t+min(uint(time_idx[row]),t-1))*512+col;
    out[row*512+col]=half(tanh(clamp(float(ep[offset]+y[row*512+col]),-10.0f,10.0f)));
""",
)

_select = kernel(
    "select_step",
    ["logits", "time_idx", "run", "lens", "previous"],
    r"""
    uint j=thread_position_in_grid.x, b=thread_position_in_grid.y, offset=b*2088;
    float best=-INFINITY;
    uint token=0;
    for(uint k=j;k<2080;k+=32){
        float v=float(logits[offset+k]);
        if(v>best){best=v; token=k;}
    }
    float high=simd_max(best);
    token=simd_min(high==best ? token : 2080u);
    int t=time_idx[b];
    bool active=t<lens[b];
    if(!active)token=0;
    if(j==0){
        int duration=token==0 ? 1:0;
        best=float(logits[offset+2080+duration]);
        for(int k=duration+1;k<5;++k){
            float v=float(logits[offset+2080+k]);
            if (v>best) {best=v;duration=k;}
        }
        int count=duration==0 ? run[b]+1:0;
        next_time[b]=t+(active ? (count>=5 ? 1:duration) : 0);
        next_run[b]=count>=5?0:count;
        ids[b]=int(token);
        prev_out[b]=token==0 ? previous[b]:int(token);
    }
""",
    ("next_time", "next_run", "ids", "prev_out"),
)

_cell = kernel(
    "lstm",
    ["hh", "ih", "tokens", "previous", "h", "c", "u", "v"],
    r"""
    uint b=thread_position_in_grid.y, j=thread_position_in_grid.x, dest=b*512+j;
    int id=tokens[b];
    if(id==0){
        hc[dest]=h[dest]; cc[dest]=c[dest]; context[dest]=half(0);
    }else{
        uint offset=id*2048+j, recurrent=b*2048+j;
        float i=float(hh[recurrent]+ih[offset]);
        float f=float(hh[recurrent+512]+ih[offset+512]);
        float g=float(hh[recurrent+1024]+ih[offset+1024]);
        float o=float(hh[recurrent+1536]+ih[offset+1536]);
        half cell=half(1.0f/(1.0f+exp(-f)))*c[dest]+half(1.0f/(1.0f+exp(-i)))*half(tanh(clamp(g,-10.0f,10.0f)));
        cc[dest]=cell;
        hc[dest]=half(1.0f/(1.0f+exp(-o)))*half(tanh(clamp(float(cell),-10.0f,10.0f)));
        context[dest]=max(half(0),u[previous[b]*512+j]+v[id*512+j]);
    }
""",
    ("hc", "cc", "context"),
)


class Decoder:
    def __init__(self, encoder, steps=16):
        self.enc = encoder
        self.steps = steps
        w = encoder.w
        emb = w["decoder.embedding.weight"]
        conv = w["decoder.conv.weight"].reshape(-1, 4, 4, 2)
        self.conv = [
            mx.einsum("ngi,goi->ngo", emb.reshape(len(emb), -1, 4), conv[:, :, :, j]).reshape(
                emb.shape
            )
            for j in range(2)
        ]
        base = "decoder.lstm."
        self.ih = mx.addmm(
            w[base + "bias_ih_l0"] + w[base + "bias_hh_l0"], emb, w[base + "weight_ih_l0"].T
        )
        self.hh = w[base + "weight_hh_l0"]
        self.proj = w["decoder.lstm_proj.weight"] * w["decoder.lstm_gate_m.g"]
        self.out_w = mx.pad(
            mx.concatenate(
                [w["joiner.output_linear.weight"][:2080], w["joiner.duration_linear.weight"]]
            ),
            [(0, 3), (0, 0)],
        )
        self.out_b = mx.pad(
            mx.concatenate(
                [w["joiner.output_linear.bias"][:2080], w["joiner.duration_linear.bias"]]
            ),
            (0, 3),
        )
        gates = mx.split(self.ih[0:1], 4, axis=1)
        cell = mx.sigmoid(gates[0]) * mx.tanh(gates[2])
        h = mx.sigmoid(gates[3]) * mx.tanh(cell)
        y = mx.maximum(self.conv[0][:1] + self.conv[1][:1], 0) + h @ self.proj.T
        self.start = [h, cell, self.enc.linear(y, "joiner.decoder_proj")]
        mx.eval(self.ih, self.conv, self.hh, self.proj, self.out_w, self.out_b, self.start)
        self.block = mx.compile(self._block)

    def initial(self, n):
        blank = mx.zeros((n,), dtype=mx.int32)
        return [blank, blank, blank] + [mx.broadcast_to(x, (n, 512)) for x in self.start]

    def _block(self, ep, lens, state):
        t, run, prev, h, c, y = state
        tokens = []
        b = ep.shape[0]
        for _ in range(self.steps):
            z = _join(
                inputs=[ep, t, y],
                grid=(512, b, 1),
                threadgroup=(128, 1, 1),
                output_shapes=[(b, 512)],
                output_dtypes=[mx.float16],
            )[0]
            logits = mx.addmm(self.out_b, z, self.out_w.T)
            t, run, ids, next_prev = _select(
                inputs=[logits, t, run, lens, prev],
                grid=(32, b, 1),
                threadgroup=(32, 1, 1),
                output_shapes=[(b,)] * 4,
                output_dtypes=[mx.int32] * 4,
            )
            h, c, conv = _cell(
                inputs=[h @ self.hh.T, self.ih, ids, prev, h, c, *self.conv],
                grid=(512, b, 1),
                threadgroup=(128, 1, 1),
                output_shapes=[(b, 512)] * 3,
                output_dtypes=[mx.float16] * 3,
            )
            new = self.enc.linear(conv + h @ self.proj.T, "joiner.decoder_proj")
            y = mx.where(ids[:, None] != 0, new, y)
            prev = next_prev
            tokens.append(ids)
        return [t, run, prev, h, c, y], mx.stack(tokens, axis=1), mx.all(t >= lens)

    def consume(self, ep, lens, state):
        ok = mx.all(mx.isfinite(ep))
        out = []
        for _ in range((5 * ep.shape[1] + self.steps - 1) // self.steps):
            state, ids, done = self.block(ep, lens, state)
            mx.eval(state, ids, done)
            out.append(ids)
            if done.item():
                for value in state[3:]:
                    ok = ok & mx.all(mx.isfinite(value))
                result = mx.concatenate(out, axis=1)
                mx.eval(ok, result)
                if not ok.item():
                    raise RuntimeError("Non-finite Metal encoder or decoder output")
                return state, result.tolist()
        raise RuntimeError("Incomplete Metal TDT decode")

    def decode(self, ep, lens):
        _, out = self.consume(ep, lens, self.initial(len(ep)))
        return [self.text(row) for row in out]

    def text(self, tokens):
        parts = (self.enc.pieces[i] for i in tokens if i != 0 and i != 12)
        return "".join(parts).replace("▁", " ").strip()
