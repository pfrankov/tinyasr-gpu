//! Use a low-energy boundary near the end of each window. The next window
//! starts at precisely that sample. Even the last window has enough context.
pub const RATE: usize = 16_000;
pub const MIN_SAMPLES: usize = 2_560;
pub const WINDOW: usize = 16 * RATE;
const BLOCK: usize = RATE / 50;

pub fn cut(pcm: &[f32], remaining: usize) -> Result<usize, &'static str> {
    let needed = remaining.min(WINDOW + 3 * BLOCK);
    if pcm.len() < needed || remaining < MIN_SAMPLES {
        return Err("At least 160 ms of mono audio at 16 kHz is required");
    }
    if !pcm[..needed].iter().all(|x| x.is_finite()) {
        return Err("Non-finite audio samples");
    }
    if remaining <= WINDOW {
        return Ok(remaining);
    }
    let start = (WINDOW / BLOCK) * 63 / 100;
    let stop = (WINDOW / BLOCK).min((remaining - 2 * RATE) / BLOCK);
    let power: Vec<f32> = pcm[(start - 3) * BLOCK..(stop + 3) * BLOCK]
        .as_chunks::<BLOCK>()
        .0
        .iter()
        .map(|b| b.iter().map(|x| x * x).sum())
        .collect();
    let offset = power
        .windows(6)
        .map(|w| w.iter().copied().map(f64::from).sum::<f64>())
        .enumerate()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap()
        .0;
    Ok((start + offset) * BLOCK)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_cover_every_sample() {
        for len in [MIN_SAMPLES, WINDOW, WINDOW + 1, WINDOW * 5 + 253] {
            let pcm = vec![0.25; WINDOW + 3 * BLOCK];
            let mut pos = 0;
            while pos < len {
                let n = cut(&pcm, len - pos).unwrap();
                assert!((MIN_SAMPLES..=WINDOW).contains(&n));
                pos += n;
                assert!(pos == len || len - pos >= 2 * RATE);
            }
            assert_eq!(pos, len);
        }
    }

    #[test]
    fn cuts_in_a_pause_and_rejects_invalid_audio() {
        let mut x = vec![1.0; 18 * RATE];
        x[12 * RATE..13 * RATE].fill(0.0);
        assert_eq!(cut(&x, x.len()), Ok(12 * RATE + 3 * BLOCK));
        assert!(cut(&x, MIN_SAMPLES - 1).is_err());
        x[10] = f32::NAN;
        assert!(cut(&x, x.len()).is_err());
        assert!(cut(&x[..200], x.len()).is_err());
    }
}
