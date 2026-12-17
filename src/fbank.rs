//! Kaldi features for the offline encoder. Adapted from dkaraush/tinyasr
//! (GPL-3.0-or-later), see NOTICE.md. Each window sees 25 ms of reflected
//! audio, advances 10 ms and produces 80 log-mel bands.

use wide::f32x4;

pub const BINS: usize = 80;
const LEN: usize = 400;
const SHIFT: usize = 160;
const FFT: usize = 512;

struct Mel {
    first: usize,
    w: Vec<f32>,
}

pub struct Fbank {
    window: Vec<f32>,
    mel: Vec<Mel>,
    tw: Vec<(f32, f32)>,
}

fn mel_scale(f: f64) -> f64 {
    1127.0 * (1.0 + f / 700.0).ln()
}

impl Fbank {
    pub fn new() -> Fbank {
        let window = (0..LEN)
            .map(|i| {
                (0.5 - 0.5 * (2.0 * core::f64::consts::PI * i as f64 / (LEN - 1) as f64).cos())
                    .powf(0.85) as f32
            })
            .collect();
        let (lo, hi) = (mel_scale(20.0), mel_scale(8000.0 - 400.0));
        let delta = (hi - lo) / (BINS + 1) as f64;
        let mel = (0..BINS)
            .map(|b| {
                let (l, c, r) = (
                    lo + b as f64 * delta,
                    lo + (b + 1) as f64 * delta,
                    lo + (b + 2) as f64 * delta,
                );
                let mut first = usize::MAX;
                let mut w = Vec::new();
                for i in 0..FFT / 2 {
                    let m = mel_scale(i as f64 * 16000.0 / FFT as f64);
                    if m > l && m < r {
                        if first == usize::MAX {
                            first = i;
                        }
                        w.push(if m <= c {
                            (m - l) / (c - l)
                        } else {
                            (r - m) / (r - c)
                        } as f32);
                    }
                }
                Mel { first, w }
            })
            .collect();
        let tw = (0..FFT / 2)
            .map(|k| {
                let a = -2.0 * core::f64::consts::PI * k as f64 / FFT as f64;
                (a.cos() as f32, a.sin() as f32)
            })
            .collect();
        Fbank { window, mel, tw }
    }

    /// Number of frames for `n` samples once the input is complete.
    pub fn num_frames(n: usize) -> usize {
        (n + SHIFT / 2) / SHIFT
    }

    /// Each SIMD lane follows the original arithmetic for one independent
    /// frame. Write directly in bit-reversed order for the radix-2 FFT.
    fn four_frames(&self, x: &[f32], first: usize, out: &mut [[f32; BINS]]) {
        let mut input = [[0.; LEN]; 4];
        let n = x.len() as isize;
        for (lane, row) in input.iter_mut().take(out.len()).enumerate() {
            let start = ((first + lane) * SHIFT + SHIFT / 2) as isize - (LEN / 2) as isize;
            if start >= 0 && start + LEN as isize <= n {
                row.copy_from_slice(&x[start as usize..start as usize + LEN]);
            } else {
                for (j, v) in row.iter_mut().enumerate() {
                    let s = start + j as isize;
                    // All accepted windows are longer than a whole frame.
                    let s = if s < 0 {
                        -s - 1
                    } else if s >= n {
                        2 * n - 1 - s
                    } else {
                        s
                    };
                    *v = x[s as usize];
                }
            }
        }
        let sample = |j: usize| f32x4::from([input[0][j], input[1][j], input[2][j], input[3][j]]);
        let mut sum = f32x4::ZERO;
        for j in 0..LEN {
            sum += sample(j);
        }
        let mean = sum / f32x4::splat(LEN as f32);
        let mut prev = sample(0) - mean;
        let mut re = [f32x4::ZERO; FFT];
        let mut im = [f32x4::ZERO; FFT];
        for (j, &weight) in self.window.iter().enumerate() {
            let v = sample(j) - mean;
            let dst = j.reverse_bits() >> (usize::BITS - FFT.ilog2());
            re[dst] = (v - f32x4::splat(0.97) * prev) * f32x4::splat(weight);
            prev = v;
        }
        self.fft(&mut re, &mut im);
        for i in 0..FFT / 2 {
            re[i] = re[i] * re[i] + im[i] * im[i];
        }
        for (b, m) in self.mel.iter().enumerate() {
            let mut energy = f32x4::ZERO;
            for (a, p) in m.w.iter().zip(&re[m.first..]) {
                energy += f32x4::splat(*a) * (*p);
            }
            for (row, e) in out.iter_mut().zip(energy.to_array()) {
                row[b] = e.max(f32::EPSILON).ln();
            }
        }
    }

    pub fn features(&self, x: &[f32]) -> Vec<f32> {
        let mut out = vec![0.0; Self::num_frames(x.len()) * BINS];
        for (group, rows) in out.as_chunks_mut::<BINS>().0.chunks_mut(4).enumerate() {
            self.four_frames(x, group * 4, rows);
        }
        out
    }

    pub(crate) fn fft(&self, re: &mut [f32x4; FFT], im: &mut [f32x4; FFT]) {
        let mut len = 2;
        while len <= FFT {
            let step = FFT / len;
            for s in (0..FFT).step_by(len) {
                for k in 0..len / 2 {
                    let (c, d) = self.tw[k * step];
                    let (c, d) = (f32x4::splat(c), f32x4::splat(d));
                    let (a, b) = (s + k, s + k + len / 2);
                    let (xr, xi) = (re[b] * c - im[b] * d, re[b] * d + im[b] * c);
                    re[b] = re[a] - xr;
                    im[b] = im[a] - xi;
                    re[a] += xr;
                    im[a] += xi;
                }
            }
            len <<= 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_scalar_filter_bank_through_partial_final_vector() {
        let mut state = 23u32;
        let pcm: Vec<_> = (0..8191)
            .map(|_| {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                (state as i32 as f32) / (i32::MAX as f32)
            })
            .collect();
        let f = Fbank::new();
        for (n, frames, tail) in [
            (2560, 16, 7.7282844),
            (2690, 17, 7.8621254),
            (2880, 18, 7.6726995),
            (8191, 51, 7.1295214),
        ] {
            let vals = f.features(&pcm[..n]);
            assert_eq!(vals.len(), frames * BINS);
            assert!((vals[0] + 4.072966).abs() < 1e-5);
            assert!((vals.last().unwrap() - tail).abs() < 1e-5);
        }
    }
}
