//! Native file recognition. All mutable language evidence is local to a pass.
mod align;
mod boundary;
mod input;
mod rank;
mod spelling;
pub(crate) mod words;

pub use input::Audio;
use std::time::{Duration, Instant};

/// Existing speaker cues in seconds. Use increasing start times and positive speaker IDs.
#[derive(Debug, Clone, Copy)]
pub struct SpeakerTurn {
    pub start: f64,
    pub end: f64,
    pub speaker: u32,
}

#[derive(Default)]
pub struct Options<'a> {
    /// Use up to five paths, align to the draft and recheck uncertain cuts.
    pub improve: bool,
    /// Optional acoustic spelling hints, one per line.
    pub terms: &'a str,
    /// If available, prefer quiet pauses at changes of speaker in the review.
    pub turns: &'a [SpeakerTurn],
}

fn speaker_gaps(turns: &[SpeakerTurn]) -> Result<Vec<[u32; 2]>, String> {
    let mut gaps = Vec::<[u32; 2]>::new();
    let mut last = None::<SpeakerTurn>;
    let mut start = 0.;
    for &turn in turns {
        if !turn.start.is_finite()
            || !turn.end.is_finite()
            || turn.speaker == 0
            || turn.start < start
            || turn.end <= turn.start
            || turn.end * 50. > (u32::MAX - 6) as f64
        {
            return Err("Invalid speaker turns".into());
        }
        if let Some(old) = last
            && turn.start >= old.end
            && turn.speaker != old.speaker
        {
            let from = ((old.end * 50.).round() as u32).saturating_sub(6);
            let to = (turn.start * 50.).round() as u32 + 6;
            if let Some(prev) = gaps.last_mut()
                && from <= prev[1]
            {
                prev[1] = to
            } else {
                gaps.push([from, to])
            }
        }
        if last.is_none_or(|old| turn.end > old.end) {
            last = Some(turn)
        }
        start = turn.start;
    }
    Ok(gaps)
}

/// Statistics and text from one isolated recording. The segment count and
/// silence intervals always describe the first-pass clock.
#[derive(Debug)]
pub struct Transcript {
    pub text: String,
    pub segments: usize,
    pub empty_ranges_s: Vec<[f64; 2]>,
    pub review_windows: usize,
    pub boundary_checks: usize,
    /// Time in the acoustic model and decoder, excluding feature extraction.
    pub compute_time: Duration,
    /// Time in the feature extractor, including any gain applied for review.
    pub feature_time: Duration,
}

use crate::{
    Recognizer,
    audio::{self, Boundary, RATE},
    decoder::{Beam, Decoded},
    fbank::Fbank,
};
use rank::{Ranker, Reading, Word};

/// Reuses the native acoustic model across files, never a previous transcript.
pub struct FileRecognizer {
    model: Recognizer,
    language: String,
}

#[derive(Clone, Copy, Debug)]
struct Span {
    from: usize,
    to: usize,
}

impl Span {
    fn start(self) -> f64 {
        self.from as f64 / RATE as f64
    }
    fn end(self) -> f64 {
        self.to as f64 / RATE as f64
    }
}

#[derive(Default)]
struct PassState {
    saved: Vec<(usize, Vec<f32>)>,
    retain: bool,
    compute: Duration,
    features: Duration,
}

impl FileRecognizer {
    /// Use an explicit "cuda" backend to require native NVIDIA inference.
    pub async fn load(weights: &[u8], language: &str, backend: &str) -> Result<Self, String> {
        Ok(Self {
            model: Recognizer::load(weights, language, backend).await?,
            language: language.to_ascii_lowercase(),
        })
    }

    pub fn backend(&self) -> &str {
        self.model.backend()
    }

    pub fn fallback(&self) -> Option<&str> {
        self.model.fallback()
    }

    async fn prepare(&mut self, terms: &str, beam: Beam) -> Result<usize, String> {
        self.model.decoder.configure(terms, beam as u32)?;
        #[cfg(all(feature = "cuda", any(target_os = "windows", target_os = "linux")))]
        if let Some(cuda) = &mut self.model.cuda {
            return cuda.prepare(&mut self.model.decoder, &self.model.encoder.template);
        }
        #[cfg(feature = "gpu")]
        if let Some(gpu) = self.model.encoder.gpu.as_mut() {
            let result = gpu.prepare_search(&self.model.decoder, 96).await;
            return Ok(self.model.encoder.gpu_result(result)?.unwrap_or(1));
        }
        Ok(1)
    }

    async fn decode(&mut self, inputs: &[&[f32]]) -> Result<Vec<Decoded>, String> {
        let model = &mut self.model;
        #[cfg(all(feature = "cuda", any(target_os = "windows", target_os = "linux")))]
        if let Some(cuda) = &mut model.cuda {
            return cuda.recognize(&model.encoder.template, &model.decoder, inputs);
        }
        #[cfg(feature = "gpu")]
        if let Some(gpu) = model.encoder.gpu.as_mut() {
            let result = gpu
                .recognize(&model.encoder.template, &model.decoder, inputs)
                .await;
            if let Some(rows) = model.encoder.gpu_result(result)? {
                return Ok(rows);
            }
        }
        // In automatic mode a device can be lost after batching. Replay
        // the entire uncommitted batch before advancing the ranker.
        let mut rows = Vec::with_capacity(inputs.len());
        for input in inputs {
            let ep = model.encoder.encode(input.to_vec(), None).await?;
            rows.push(model.decoder.decode(&ep)?);
        }
        Ok(rows)
    }

    async fn pass(
        &mut self,
        pcm: &Audio<'_>,
        spans: &[Span],
        beam: Beam,
        terms: &str,
        times: &mut PassState,
    ) -> Result<Vec<Reading>, String> {
        let group = self.prepare(terms, beam).await?;
        let mut rank = Ranker::new(&self.language, terms);
        let mut out = Vec::with_capacity(spans.len());
        for batch in spans.chunks(group) {
            let start = Instant::now();
            let frames = pcm.features(&self.model.fbank, batch, beam.refines(), &times.saved)?;
            times.features += start.elapsed();
            let active = |x: &Vec<f32>| !x.iter().all(|&v| v == f32::EPSILON.ln());
            let inputs: Vec<_> = frames
                .iter()
                .filter(|x| active(x))
                .map(Vec::as_slice)
                .collect();
            let start = Instant::now();
            let mut results = if inputs.is_empty() {
                Vec::new()
            } else {
                self.decode(&inputs).await?
            }
            .into_iter();
            times.compute += start.elapsed();
            if results.len() != inputs.len() {
                return Err("Missing native decoder output".into());
            }
            for (span, frame) in batch.iter().zip(&frames) {
                let decoded = if active(frame) {
                    results.next().unwrap()
                } else {
                    Decoded::default()
                };
                out.push(rank.select(
                    decoded,
                    span.from as f64 / RATE as f64,
                    span.to as f64 / RATE as f64,
                ));
            }
            if times.retain {
                // Bound resident mel data regardless of the recording length.
                const MAX_SAVED: usize =
                    128 * 1024 * 1024 / (crate::fbank::BINS * size_of::<f32>());
                for (span, block) in batch.iter().zip(frames) {
                    if Fbank::num_frames(span.to) > MAX_SAVED {
                        break;
                    }
                    times.saved.push((span.from, block));
                }
            }
        }
        Ok(out)
    }

    /// Recognize this recording with fresh language evidence.
    /// The review and its selected boundary checks use the same weights.
    pub async fn transcribe(
        &mut self,
        pcm: &Audio<'_>,
        options: Options<'_>,
    ) -> Result<Transcript, String> {
        let result = self.process(pcm, options).await;
        self.model.decoder.hints = Default::default();
        result
    }

    async fn process(
        &mut self,
        pcm: &Audio<'_>,
        options: Options<'_>,
    ) -> Result<Transcript, String> {
        let Options {
            improve,
            terms,
            turns,
        } = options;
        let gaps = speaker_gaps(turns)?;
        let mut times = PassState {
            retain: improve,
            ..Default::default()
        };
        let mut review_windows = 0;
        let mut boundary_checks = 0;
        let mut cut = Boundary::for_language(&self.language).file();
        let first = pcm.windows(cut, &[])?;
        let mut parts = self
            .pass(pcm, &first, Beam::Greedy, terms, &mut times)
            .await?;
        times.retain = false;
        let dictionary = Ranker::new(&self.language, terms);
        spelling::correct(&mut parts, &dictionary);
        if improve {
            cut.limit = audio::REVIEW_WINDOW;
            let review = pcm.windows(cut, &gaps)?;
            review_windows = review.len();
            let refined = self
                .pass(pcm, &review, Beam::Five, terms, &mut times)
                .await?;
            let aligned = align::align(&parts, &first, &refined, &review);
            let mut merged: Vec<_> = parts
                .iter()
                .cloned()
                .zip(aligned)
                .map(|(old, next)| old.refine(next))
                .collect();
            for (old, next) in parts.iter().zip(&mut merged) {
                spelling::preserve(old, next, &dictionary);
            }
            let (indices, selected) =
                boundary::clips(&self.language, pcm, &first, &parts, &merged)?;
            boundary_checks = selected.len();
            if !selected.is_empty() {
                let checks = self
                    .pass(pcm, &selected, Beam::Greedy, terms, &mut times)
                    .await?;
                boundary::repair(
                    &self.language,
                    &first,
                    &mut merged,
                    &indices,
                    &checks,
                    terms,
                );
            }
            spelling::correct(&mut merged, &dictionary);
            parts = merged;
        }
        let mut text = String::new();
        let mut empty_ranges_s = Vec::new();
        for (row, span) in parts.iter().zip(&first) {
            if row.text.is_empty() {
                empty_ranges_s.push([span.start(), span.end()]);
            } else {
                if !text.is_empty() {
                    text.push(' ')
                }
                text.push_str(&row.text);
            }
        }
        Ok(Transcript {
            text,
            segments: first.len(),
            review_windows,
            boundary_checks,
            empty_ranges_s,
            compute_time: times.compute,
            feature_time: times.features,
        })
    }
}

#[cfg(test)]
mod tests;
