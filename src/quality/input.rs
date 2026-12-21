use super::{
    Span,
    audio::{self, Boundary, RATE},
};
use crate::fbank::Fbank;
use std::borrow::Cow;
#[cfg(feature = "cli")]
use std::{
    io::{Read, Seek, SeekFrom, Write},
    sync::Mutex,
};

/// One recording shared by the draft, the review and the selected rechecks.
pub struct Audio<'a> {
    sample_count: usize,
    source: Source<'a>,
}

enum Source<'a> {
    Samples(&'a [f32]),
    #[cfg(feature = "cli")]
    Buffered(Mutex<tempfile::SpooledTempFile>),
}

impl<'a> Audio<'a> {
    /// Borrow the caller's mono 16 kHz PCM without copying the recording.
    pub fn from_samples(samples: &'a [f32]) -> Self {
        Self {
            sample_count: samples.len(),
            source: Source::Samples(samples),
        }
    }

    pub fn duration(&self) -> f64 {
        self.sample_count as f64 / RATE as f64
    }

    pub(super) fn slice(&self, span: Span) -> Result<Cow<'_, [f32]>, String> {
        if span.to < span.from || span.to > self.sample_count {
            return Err("Invalid PCM range".into());
        }
        match &self.source {
            Source::Samples(samples) => Ok(Cow::Borrowed(&samples[span.from..span.to])),
            #[cfg(feature = "cli")]
            Source::Buffered(file) => {
                let mut samples = vec![0.0; span.to - span.from];
                let mut reader = file.lock().map_err(|_| "Cannot read buffered audio")?;
                reader
                    .seek(SeekFrom::Start(span.from as u64 * 4))
                    .map_err(|e| e.to_string())?;
                reader
                    .read_exact(bytemuck::cast_slice_mut(&mut samples))
                    .map_err(|e| e.to_string())?;
                Ok(Cow::Owned(samples))
            }
        }
    }

    pub(super) fn windows(
        &self,
        boundary: Boundary,
        gaps: &[[u32; 2]],
    ) -> Result<Vec<Span>, String> {
        let mut at = 0;
        let mut spans = Vec::new();
        while at < self.sample_count {
            let remaining = self.sample_count - at;
            let lookahead = remaining.min(boundary.limit + 2 * RATE);
            let pcm = self.slice(Span {
                from: at,
                to: at + lookahead,
            })?;
            let n = boundary.cut_near_turns(&pcm, remaining, at as u64, gaps)?;
            spans.push(Span {
                from: at,
                to: at + n,
            });
            at += n;
        }
        if spans.is_empty() {
            return Err("Empty recording".into());
        }
        Ok(spans)
    }

    pub(super) fn features(
        &self,
        bank: &Fbank,
        batch: &[Span],
        lift: bool,
        saved: &[(usize, Vec<f32>)],
    ) -> Result<Vec<Vec<f32>>, String> {
        let mut frames = vec![Vec::new(); batch.len()];
        let fill = |offset: usize, slice: &mut [Vec<f32>]| -> Result<(), String> {
            for (dst, &span) in slice.iter_mut().zip(&batch[offset..]) {
                let mut pcm = self.slice(span)?;
                *dst = if lift && let Some(gain) = audio::quiet_gain(&pcm) {
                    pcm.to_mut().iter_mut().for_each(|v| *v *= gain);
                    bank.features(&pcm)
                } else {
                    bank.recut(&pcm, span.from, saved)
                };
            }
            Ok(())
        };
        if frames.len() < 12 {
            fill(0, &mut frames)?
        } else {
            let workers = std::thread::available_parallelism().map_or(1, |v| v.get().min(4));
            let size = frames.len().div_ceil(workers);
            std::thread::scope(|scope| -> Result<(), String> {
                let (first, rest) = frames.split_at_mut(size);
                let mut handles = Vec::new();
                for (i, group) in rest.chunks_mut(size).enumerate() {
                    let run = &fill;
                    handles.push(
                        std::thread::Builder::new()
                            .spawn_scoped(scope, move || run((i + 1) * size, group))
                            .map_err(|e| e.to_string())?,
                    );
                }
                fill(0, first)?;
                for handle in handles {
                    handle.join().map_err(|_| "Feature worker failed")??;
                }
                Ok(())
            })?;
        }
        Ok(frames)
    }
}

#[cfg(feature = "cli")]
impl Audio<'static> {
    /// Buffer a validated first block and the remaining decoded recording.
    /// Above 32 MiB the samples live in a temporary file removed on drop.
    pub fn from_recording(
        first: &[f32],
        mut rest: crate::media::Recording,
    ) -> Result<Self, String> {
        Self::buffer(first, &mut rest, 32 << 20)
    }

    fn buffer(
        first: &[f32],
        rest: &mut crate::media::Recording,
        budget: usize,
    ) -> Result<Self, String> {
        let mut data = tempfile::spooled_tempfile(budget);
        let mut sample_count = 0usize;
        let mut append = |block: &[f32]| -> Result<(), String> {
            sample_count = sample_count
                .checked_add(block.len())
                .ok_or("Recording too long")?;
            data.write_all(bytemuck::cast_slice(block))
                .map_err(|e| format!("Cannot buffer audio: {e}"))
        };
        append(first)?;
        while let Some(block) = rest.next_chunk()? {
            append(&block)?
        }
        Ok(Self {
            sample_count,
            source: Source::Buffered(Mutex::new(data)),
        })
    }
}

#[cfg(all(test, feature = "cli"))]
mod tests {
    use super::*;
    use crate::media::Recording;
    use std::io::Cursor;

    #[test]
    fn rolled_audio_and_borrowed_samples_give_the_same_features() {
        let bytes = include_bytes!("../../tests/fixtures/ru.wav");
        let load = || Recording::open(Box::new(Cursor::new(bytes.as_slice()))).unwrap();
        let signal = load().next_chunk().unwrap().unwrap();
        let mut recording = load();
        let saved = Audio::buffer(&signal, &mut recording, 1024).unwrap();
        let Source::Buffered(file) = &saved.source else {
            unreachable!()
        };
        assert!(file.lock().unwrap().is_rolled());
        let mut samples = signal.clone();
        samples.extend(signal);
        let borrowed = Audio::from_samples(&samples);
        let spans = [
            Span {
                from: 320,
                to: 53_120,
            },
            Span {
                from: 63200,
                to: 100480,
            },
        ];
        let values = Fbank::new();
        for lift in [false, true] {
            assert_eq!(
                borrowed.features(&values, &spans, lift, &[]).unwrap(),
                saved.features(&values, &spans, lift, &[]).unwrap()
            );
        }
        let bad = Span {
            from: 0,
            to: samples.len() + 1,
        };
        assert!(saved.slice(bad).is_err());
        assert!(borrowed.slice(bad).is_err());
    }
}
