//! Greedy RNN-T and token-and-duration transducers. All catalogued models
//! share a 512-wide decoder/joiner. Emission times use UTF-16 in browsers.
#[cfg(all(feature = "gpu", any(target_arch = "wasm32", test)))]
pub(crate) mod tables;
use crate::tzf::Language;
use std::collections::BTreeMap;
use wide::f32x4;

const D: usize = 512;
type Row = [f32; D];
type Tensors = BTreeMap<String, Vec<f32>>;

struct Matrix<const K: usize = D> {
    rows: Vec<f32>,
    bias: Vec<f32>,
}

impl<const K: usize> Matrix<K> {
    fn load(t: &mut Tensors, key: &str) -> Self {
        let rows = t.remove(&format!("{key}.weight")).unwrap();
        let bias = t
            .remove(&format!("{key}.bias"))
            .unwrap_or_else(|| vec![0.; rows.len() / K]);
        assert_eq!(rows.len(), bias.len() * K, "{key}");
        Self { rows, bias }
    }

    // IDs are strictly ascending. Compact in place to avoid a second copy
    // of large vocabularies (e.g. Chinese and Arabic).
    fn select(mut self, ids: &[usize]) -> Self {
        for (dst, &src) in ids.iter().enumerate() {
            if dst != src {
                self.rows.copy_within(src * K..(src + 1) * K, dst * K);
                self.bias[dst] = self.bias[src];
            }
        }
        self.rows.truncate(ids.len() * K);
        self.bias.truncate(ids.len());
        self
    }

    fn apply(&self, x: &[f32; K], dst: &mut [f32]) {
        debug_assert_eq!(dst.len(), self.bias.len());
        matvec(&self.rows, x, &self.bias, dst);
    }
}

#[inline]
fn load4(x: &[f32]) -> f32x4 {
    f32x4::from(<[f32; 4]>::try_from(&x[..4]).unwrap())
}

// Reuse each 16-value input block across two outputs. Four independent
// accumulators per row preserve the reduction order of the single-row path.
#[inline]
fn dot2<const K: usize>(a: &[f32; K], b: &[f32; K], x: &[f32; K]) -> [f32; 2] {
    let mut s = [[f32x4::ZERO; 4]; 2];
    for ((a, b), c) in a
        .as_chunks::<16>()
        .0
        .iter()
        .zip(b.as_chunks::<16>().0)
        .zip(x.as_chunks::<16>().0)
    {
        for i in 0..4 {
            let r = i * 4..i * 4 + 4;
            let v = load4(&c[r.clone()]);
            s[0][i] += load4(&a[r.clone()]) * v;
            s[1][i] += load4(&b[r]) * v;
        }
    }
    s.map(|q| ((q[0] + q[1]) + (q[2] + q[3])).reduce_add())
}

#[inline]
fn dot<const K: usize>(w: &[f32; K], x: &[f32; K]) -> f32 {
    dot2(w, w, x)[0]
}

fn matvec<const K: usize>(w: &[f32], x: &[f32; K], b: &[f32], dst: &mut [f32]) {
    debug_assert!(K.is_multiple_of(16));
    debug_assert_eq!(w.len(), dst.len() * K);
    debug_assert_eq!(b.len(), dst.len());
    let rows = w.as_chunks::<K>().0;
    let mut i = 0;
    while i + 1 < dst.len() {
        let [u, v] = dot2(&rows[i], &rows[i + 1], x);
        dst[i] = u + b[i];
        dst[i + 1] = v + b[i + 1];
        i += 2;
    }
    if i < dst.len() {
        dst[i] = dot(&rows[i], x) + b[i];
    }
}

fn sigmoid(x: f32x4) -> f32x4 {
    f32x4::ONE / (f32x4::ONE + (-x).exp())
}

struct Lstm {
    input: Matrix,
    recurrent: Vec<f32>,
    projection: Matrix,
    // Only project a token's input to LSTM gates once across segments.
    gates: Vec<Option<Box<[f32]>>>,
}

impl Lstm {
    fn load(t: &mut Tensors, vocab: usize) -> Option<Self> {
        let mut bias = t.remove("decoder.lstm.bias_ih_l0")?;
        for (i, b) in bias.iter_mut().zip(&t["decoder.lstm.bias_hh_l0"]) {
            *i += b;
        }
        let mut projection = Matrix::load(t, "decoder.lstm_proj");
        let gate = t["decoder.lstm_gate_m.g"][0];
        for w in &mut projection.rows {
            *w *= gate;
        }
        Some(Self {
            input: Matrix {
                rows: t.remove("decoder.lstm.weight_ih_l0").unwrap(),
                bias,
            },
            recurrent: t.remove("decoder.lstm.weight_hh_l0").unwrap(),
            projection,
            gates: vec![None; vocab],
        })
    }

    fn advance(&mut self, s: &mut State, token: usize, embedding: &Row, y: &mut Row) {
        let input = self.gates[token].get_or_insert_with(|| {
            let mut gates = vec![0.; 4 * D];
            self.input.apply(embedding, &mut gates);
            gates.into_boxed_slice()
        });
        let mut gates = [0.; 4 * D];
        matvec(&self.recurrent, &s.hidden, input, &mut gates);
        for j in (0..D).step_by(4) {
            let next = sigmoid(load4(&gates[D + j..])) * load4(&s.cell[j..])
                + sigmoid(load4(&gates[j..])) * load4(&gates[2 * D + j..]).tanh();
            s.cell[j..j + 4].copy_from_slice(next.as_array());
            s.hidden[j..j + 4]
                .copy_from_slice((sigmoid(load4(&gates[3 * D + j..])) * next.tanh()).as_array());
        }
        let mut h = [0.; D];
        self.projection.apply(&s.hidden, &mut h);
        for (v, w) in y.iter_mut().zip(h) {
            *v += w;
        }
    }
}

// Grouped causal convolution over two (Zipformer) or three (Zapformer) tokens.
fn grouped<const N: usize>(w: &[f32], ctx: &[&Row]) -> Row {
    std::array::from_fn(|j| {
        let mut sum = 0.;
        for ch in 0..4 {
            let col = j / 4 * 4 + ch;
            let base = (j * 4 + ch) * N;
            if N == 2 {
                sum += ctx[0][col] * w[base] + ctx[1][col] * w[base + 1];
            } else {
                for k in 0..N {
                    sum += ctx[k][col] * w[base + k];
                }
            }
        }
        sum.max(0.)
    })
}

struct Conv2 {
    weights: Vec<f32>,
    bias: Vec<f32>,
    input: Matrix,
    output: Matrix<{ D / 2 }>,
    gate: f32,
}

impl Conv2 {
    fn load(t: &mut Tensors) -> Option<Self> {
        Some(Self {
            weights: t.remove("decoder.conv2_dw.weight")?,
            bias: t.remove("decoder.conv2_dw.bias").unwrap(),
            input: Matrix::load(t, "decoder.conv2_in"),
            output: Matrix::load(t, "decoder.conv2_out"),
            gate: t["decoder.conv2_gate.g"][0],
        })
    }

    fn apply(&self, w: &[f32], ctx: &[&Row]) -> Row {
        let mut dw: Row = self.bias.as_slice().try_into().unwrap();
        let mut last = [0.; D];
        for (tap, window) in ctx.windows(3).enumerate() {
            last = grouped::<3>(w, window);
            for (c, v) in dw.iter_mut().enumerate() {
                *v += self.weights[c * 4 + tap] * last[c];
            }
        }
        let mut vg = [0.; D];
        self.input.apply(&dw, &mut vg);
        let mut mid = [0.; D / 2];
        for (j, out) in mid.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let g = load4(&vg[D / 2 + j * 4..]);
            *out = (load4(&vg[j * 4..]) * (g * sigmoid(g))).to_array();
        }
        let mut res = [0.; D];
        self.output.apply(&mid, &mut res);
        for (v, z) in last.iter_mut().zip(res) {
            *v += self.gate * z;
        }
        last
    }
}

pub struct Decoder {
    pieces: Vec<String>,
    ids: Vec<usize>,
    embedding: Vec<f32>,
    conv: Vec<f32>,
    conv2: Option<Conv2>,
    lstm: Option<Lstm>,
    language: Option<Box<Row>>,
    decoder: Matrix,
    logits: Matrix,
    durations: Option<Matrix>,
}

struct State {
    ctx: [usize; 6],
    cell: Row,
    hidden: Row,
    out: Row,
}

#[derive(Default)]
pub(crate) struct Decoded {
    pub text: String,
    // JS and Intl.Segmenter index UTF-16 code units. A 16 s window has at
    // most 400 emission frames. Native text-only builds need no timing buffer.
    #[cfg(any(target_arch = "wasm32", test))]
    pub frames: Vec<u16>,
}

impl Decoded {
    fn append(&mut self, id: usize, piece: &str, _frame: usize) {
        if id == 12 {
            return; // EOU updates decoder state but has no printable characters.
        }
        for c in piece.chars() {
            let c = if c == '▁' { ' ' } else { c };
            if self.text.is_empty() && c.is_whitespace() {
                continue;
            }
            self.text.push(c);
            #[cfg(any(target_arch = "wasm32", test))]
            self.frames
                .extend(std::iter::repeat_n(_frame as u16, c.len_utf16()));
        }
    }

    fn finish(mut self) -> Self {
        self.text.truncate(self.text.trim_end().len());
        #[cfg(any(target_arch = "wasm32", test))]
        self.frames.truncate(self.text.encode_utf16().count());
        self
    }
}

impl Decoder {
    pub fn load(mut t: Tensors, pieces: Vec<String>, language: &Language) -> Self {
        let ids = language.ids(&pieces);
        assert_eq!(ids.first(), Some(&0));
        let embedding = t.remove("decoder.embedding.weight").unwrap();
        let language = t
            .get("lang_dec.weight")
            .map(|v| Box::new(v.as_chunks::<D>().0[language.slot]));
        let logits = Matrix::load(&mut t, "joiner.output_linear").select(&ids);
        Self {
            pieces,
            ids,
            language,
            logits,
            lstm: Lstm::load(&mut t, embedding.len() / D),
            embedding,
            conv: t.remove("decoder.conv.weight").unwrap(),
            conv2: Conv2::load(&mut t),
            decoder: Matrix::load(&mut t, "joiner.decoder_proj"),
            durations: t
                .contains_key("joiner.duration_linear.weight")
                .then(|| Matrix::load(&mut t, "joiner.duration_linear")),
        }
    }

    fn advance(&mut self, s: &mut State, token: usize) {
        s.ctx.rotate_left(1);
        s.ctx[5] = token;
        let rows = self.embedding.as_chunks::<D>().0;
        let ctx = s.ctx.map(|id| &rows[id]);
        let mut y = match &self.conv2 {
            Some(c) => c.apply(&self.conv, &ctx),
            None => grouped::<2>(&self.conv, &ctx[4..]),
        };
        if let Some(lstm) = &mut self.lstm {
            lstm.advance(s, token, ctx[5], &mut y);
        }
        if let Some(lang) = &self.language {
            for (a, b) in y.iter_mut().zip(lang.iter()) {
                *a += b;
            }
        }
        self.decoder.apply(&y, &mut s.out);
    }

    pub fn decode(&mut self, ep: &[f32]) -> Result<Decoded, &'static str> {
        if ep.is_empty() || !ep.len().is_multiple_of(D) || !ep.iter().all(|v| v.is_finite()) {
            return Err("Invalid encoder output");
        }
        let mut state = State {
            ctx: [0; 6],
            cell: [0.; D],
            hidden: [0.; D],
            out: [0.; D],
        };
        self.advance(&mut state, 0);
        let mut result = Decoded::default();
        let mut logits = vec![0.; self.ids.len()];
        let mut joined = [0.; D];
        let (mut t, mut run) = (0, 0);
        let limit = if self.durations.is_some() { 5 } else { 3 };
        while t < ep.len() / D {
            for (j, v) in joined.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                *v = (load4(&ep[t * D + j * 4..]) + load4(&state.out[j * 4..]))
                    .tanh()
                    .to_array();
            }
            self.logits.apply(&joined, &mut logits);
            let token = self.ids[best(&logits, 0)];
            let mut step = if let Some(d) = &self.durations {
                let mut durations = [0.; 5];
                d.apply(&joined, &mut durations);
                best(&durations, usize::from(token == 0))
            } else {
                usize::from(token == 0)
            };
            if token != 0 {
                result.append(token, &self.pieces[token], t);
                self.advance(&mut state, token);
            }
            run = if step == 0 { run + 1 } else { 0 };
            if run == limit {
                step = 1;
                run = 0;
            }
            t += step;
        }
        Ok(result.finish())
    }
}

fn best(values: &[f32], start: usize) -> usize {
    let mut high = values[start];
    let mut winner = start;
    for (i, &score) in values.iter().enumerate().skip(start + 1) {
        if score > high {
            winner = i;
            high = score;
        }
    }
    winner
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn output_keeps_emission_frames_aligned_to_utf16() {
        let mut out = Decoded::default();
        out.append(1, "▁▁", 0);
        out.append(2, "▁Ночь", 3);
        out.append(12, "\"", 5);
        out.append(3, "▁🌙", 7);
        out.append(4, "山и\u{306}", 7);
        out.append(5, "!▁ ", 12);
        let out = out.finish();
        assert_eq!(out.text, "Ночь 🌙山и\u{306}!");
        assert_eq!(out.frames, [3, 3, 3, 3, 7, 7, 7, 7, 7, 7, 12]);
    }

    #[test]
    fn blank_moves_forward_and_ties_choose_first() {
        let d = [8., 4., 4., 1., 2.];
        assert_eq!(best(&d, 1), 1);
        assert_eq!(best(&d, 0), 0);
    }
    #[test]
    fn simd_dot_uses_entire_row() {
        let w = std::array::from_fn::<_, D, _>(|i| i as f32);
        assert_eq!(dot(&w, &[0.5; D]), (0..D).sum::<usize>() as f32 * 0.5);
    }
    #[test]
    fn paired_projection_preserves_odd_tail_and_bias() {
        let w = (0..5 * D)
            .map(|i| (i % 29) as f32 - 14.)
            .collect::<Vec<_>>();
        let x = std::array::from_fn::<_, D, _>(|j| (j % 17) as f32 / 16.);
        let bias = [1., 2., -3., 4., 5.];
        let mut y = [0.; 5];
        matvec(&w, &x, &bias, &mut y);
        for (row, actual) in y.into_iter().enumerate() {
            let expected = (0..D).fold(bias[row], |s, j| s + x[j] * w[row * D + j]);
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn classifier_preserves_selected_rows() {
        let m = Matrix::<2> {
            rows: vec![0., 1., 2., 3., 4., 5., 6., 7.],
            bias: vec![1., 2., 3., 4.],
        }
        .select(&[0, 2, 3]);
        assert_eq!(m.rows, [0., 1., 4., 5., 6., 7.]);
        assert_eq!(m.bias, [1., 3., 4.]);
    }
}
