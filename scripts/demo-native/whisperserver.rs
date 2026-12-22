//! Build as an example of the verified WhisperServer TinyASRGPU crate.
//! Read the same float WAV as the other engines. Never load transcripts here.
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read},
    path::Path,
    time::Instant,
};
use tinyasr_gpu::quality::{Delivery, Engine, Profile};

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect()
}

fn read(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take((limit + 1) as u64).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err("Oversized input".into());
    }
    Ok(bytes)
}

fn waveform(data: &[u8]) -> Result<Vec<f32>, String> {
    if data.len() < 58 + 2560 * 4
        || &(data[..4]) != b"RIFF"
        || data[4..8] != ((data.len() - 8) as u32).to_le_bytes()
        || &data[8..20] != b"WAVEfmt \x12\0\0\0"
        || &data[20..38] != b"\x03\0\x01\0\x80\x3e\0\0\0\xfa\0\0\x04\0\x20\0\0\0"
        || &data[38..46] != b"fact\x04\0\0\0"
        || &data[50..54] != b"data"
        || data[54..58] != ((data.len() - 58) as u32).to_le_bytes()
        || !(data.len() - 58).is_multiple_of(4)
        || data[46..50] != (((data.len() - 58) / 4) as u32).to_le_bytes()
    {
        return Err("Expected mono 16 kHz IEEE float WAV with a 58-byte header".into());
    }
    let samples = data[58..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect::<Vec<_>>();
    if !samples.iter().all(|x| x.is_finite()) {
        return Err("Invalid PCM".into());
    }
    Ok(samples)
}

// Explicit devices only. The two studies each have one hardware target.
#[cfg(target_os = "macos")]
const DEVICE: (&str, &str) = ("metal", "Metal · ");
#[cfg(not(target_os = "macos"))]
const DEVICE: (&str, &str) = ("cuda", "CUDA · ");

fn run() -> Result<(), String> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let [checkpoint, lang, model, runs, files @ ..] = args.as_slice() else {
        return Err("Expected WEIGHTS LANG MODEL MEASURED_RUNS WAV...".into());
    };
    let count = runs.parse::<usize>().map_err(|_| "Invalid run count")?;
    if count > 3
        || files.is_empty()
        || files.len() > 800
        || count > 0 && files.len() != 1
        || !matches!(lang.as_str(), "ru" | "en")
    {
        return Err("Invalid file count, language or run count".into());
    }
    let weights = read(Path::new(checkpoint), 128 << 20)?;
    let profile = match model.as_str() {
        "tinyasr" => Profile::Quality,
        "tinyasr-fast" => Profile::Fast,
        _ => return Err("Expected tinyasr or tinyasr-fast".into()),
    };
    let mut engine = Engine::with_profile(&weights, lang, DEVICE.0, profile)?;
    if !engine.backend().starts_with(DEVICE.1) {
        return Err(format!("{} required", DEVICE.0));
    }
    println!(
        "{}",
        json!({"model":model, "device":engine.backend(),"engine":"WhisperServer","weights":sha(&weights),"language":lang})
    );
    drop(weights);
    for file in files {
        let bytes = read(
            Path::new(file),
            if count == 0 {
                4 << 20
            } else {
                58 + 57_600_000 * 4
            },
        )?;
        let pcm = waveform(&bytes)?;
        let digest = sha(&bytes);
        drop(bytes);
        let fingerprint = sha(bytemuck::cast_slice(&pcm));
        for pass in 0..=count {
            let started = Instant::now();
            engine.start("", count > 0)?;
            let (end, segments) =
                engine.next_with(&pcm, Delivery::File, usize::MAX, |_| None, |_| false)?;
            let text = segments
                .iter()
                .map(|x| x.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let ms = started.elapsed().as_secs_f64() * 1000.;
            let model_ms = engine.device_time().map(|clock| clock.total() * 1000.);
            engine.clear();
            if end != pcm.len() || !engine.backend().starts_with(DEVICE.1) {
                return Err("Incomplete GPU result".into());
            }
            println!(
                "{}",
                json!({"run":pass,"ms":ms,"model_ms":model_ms,"transcript":sha(text.as_bytes()),"text":text,
                "samples":end,"audio":digest,"pcm":fingerprint,"segments":segments.len()})
            );
        }
    }
    Ok(())
}

fn main() -> io::Result<()> {
    run().map_err(io::Error::other)
}
