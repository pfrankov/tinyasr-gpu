//! Local speaker activity and speaker embeddings. The two models are
//! independent of the transcription language and loaded only on request.
pub mod analysis;
mod cpu;
mod features;
pub(crate) mod model;
mod onnx;

use crate::graph::Plan;
use model::Op;
use onnx::Tensors;

pub const SAMPLES: usize = 160_000;
pub const FRAMES: usize = 589;
// 3.19 seconds at 16 kHz produce 320 centered mel frames. A single
// fixed window keeps short backchannels and longer replies batchable.
pub const CROP: usize = 320;
pub const DIM: usize = 192;

struct Models {
    weights: Vec<f32>,
    segment: Plan<Op>,
    voice: Plan<Op>,
    gain: f32,
    bias: f32,
    frontend: features::Frontend,
}

impl Models {
    fn new(seg: &[u8], voice: &[u8]) -> Result<Self, &'static str> {
        let s = Tensors::new(seg, 40)?;
        let t = Tensors::new(voice, 62)?;
        let mut weights = Vec::with_capacity(7_500_000);
        weights.resize(3072, 0.);
        let segment = model::segmentation(&s, &mut weights)?;
        let voice = model::embedding(&t, &mut weights)?;
        let gain = s.read(0, 1)?[0];
        let bias = s.read(1, 1)?[0];
        let frontend = features::Frontend::new(&t)?;
        Ok(Self {
            weights,
            segment,
            voice,
            gain,
            bias,
            frontend,
        })
    }
    fn normalize(&self, x: &mut [f32]) {
        let mean = x.iter().map(|&v| v as f64).sum::<f64>() / x.len() as f64;
        let var = x.iter().map(|&v| (v as f64 - mean).powi(2)).sum::<f64>() / x.len() as f64;
        let scale = self.gain / (var as f32 + 1e-5).sqrt();
        for v in x {
            *v = (*v - mean as f32) * scale + self.bias;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};
    #[test]
    #[ignore = "requires the pinned ONNX weights and reference frames"]
    fn windows() {
        let dir = PathBuf::from(std::env::var_os("SPEAKER_REFERENCE").unwrap());
        let read = |name: &str| fs::read(dir.join(name)).unwrap();
        let backend = std::env::var("SPEAKER_GPU").unwrap_or_else(|_| "cpu".into());
        let pcm = read("samples.f32")
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&v| f32::from_le_bytes(v))
            .collect::<Vec<_>>();
        pollster::block_on(async {
            let mut engine =
                analysis::Engine::new(&read("segment.onnx"), &read("voice.onnx"), &backend)
                    .await
                    .unwrap();
            assert!(engine.fallback.is_none());
            assert_eq!(engine.backend() == "CPU", backend == "cpu");
            assert!(engine.capacity() > 0);
            let single = engine.analyze(&pcm, SAMPLES).await.unwrap();
            assert!(single.support.iter().any(|&n| n > 0));
            let mut pair = pcm.clone();
            pair.resize(2 * SAMPLES, 0.);
            let batch = engine.analyze(&pair, SAMPLES).await.unwrap();
            assert_eq!(&batch.activity[..FRAMES], &single.activity);
            assert!(batch.activity[FRAMES..].iter().all(|&v| v == 0));
            assert!(batch.vectors[3 * DIM..].iter().all(|&v| v == 0.));
            assert!(engine.analyze(&[], 0).await.is_err());
        })
    }
    #[test]
    #[ignore = "requires the pinned ONNX weights and reference frames"]
    fn reference() {
        let dir = PathBuf::from(std::env::var_os("SPEAKER_REFERENCE").unwrap());
        let read = |name: &str| fs::read(dir.join(name)).unwrap();
        let vector = |name: &str| {
            read(name)
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&b| f32::from_le_bytes(b))
                .collect::<Vec<_>>()
        };
        let models = Models::new(&read("segment.onnx"), &read("voice.onnx")).unwrap();
        let audio = vector("samples.f32");
        let mut x = audio[..SAMPLES].to_vec();
        let mut speaker = vec![0.; 80 * CROP];
        models
            .frontend
            .features(&audio[..features::CLIP], &mut speaker);
        models.normalize(&mut x);
        let mut scratch = cpu::Scratch::default();
        #[cfg(feature = "gpu")]
        let mut gpu = std::env::var("SPEAKER_GPU").ok().map(|backend| {
            pollster::block_on(crate::gpu::Gpu::speaker(&models.weights, &backend)).unwrap()
        });
        for (plan, input, gold) in [
            (&models.segment, x, "scores.f32"),
            (&models.voice, speaker, "embedding.f32"),
        ] {
            let t = std::time::Instant::now();
            let values = scratch.run(plan, &models.weights, &input);
            println!(
                "{gold} time {:?}, space {:?}, ops {}",
                t.elapsed(),
                plan.sizes,
                plan.steps.len()
            );
            let reference = vector(gold);
            check(&values, &reference);
            #[cfg(feature = "gpu")]
            if let Some(device) = gpu.as_mut() {
                let n = device.speaker_limit(plan).min(16);
                let data = input.repeat(n);
                for count in [1, n, n] {
                    let now = std::time::Instant::now();
                    let result = pollster::block_on(device.infer_speakers(
                        plan,
                        &data[..count * input.len()],
                        count,
                    ))
                    .unwrap();
                    println!("{} {gold} batch {count}: {:?}", device.name, now.elapsed());
                    assert_eq!(result.len(), count * values.len());
                    check(&result[result.len() - values.len()..], &reference);
                }
            }
        }
    }
    fn check(actual: &[f32], expected: &[f32]) {
        if expected.len() == FRAMES * 7 {
            let mut mismatch = 0;
            for (out, ref0) in actual
                .as_chunks::<8>()
                .0
                .iter()
                .zip(expected.as_chunks::<7>().0)
            {
                let label = |a: &[f32]| (0..7).max_by(|&i, &j| a[i].total_cmp(&a[j])).unwrap();
                mismatch += usize::from(label(out) != label(ref0));
            }
            println!("different segmentation frames {mismatch}");
            assert!(mismatch <= 2);
        } else {
            assert_eq!(actual.len(), DIM);
            let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
            let cos =
                dot(actual, expected) / (dot(actual, actual) * dot(expected, expected)).sqrt();
            println!("embedding similarity {cos}");
            assert!(cos > 0.9999);
        }
    }
}
