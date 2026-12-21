//! Warm native PCM-to-text latency. File reading, model allocation and scoring are outside the timer.
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{env, fs, io, time::Instant};
use tinyasr_gpu::{
    media::Recording,
    quality::{Audio, FileRecognizer, Options},
};

fn sha(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}

async fn run() -> Result<(), String> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let [backend, weights, file, lang, count] = args.as_slice() else {
        return Err("Expected BACKEND WEIGHTS AUDIO LANGUAGE RUNS".into());
    };
    let n = count
        .parse::<usize>()
        .ok()
        .filter(|n| *n <= 20)
        .ok_or("Invalid run count")?;
    let data = fs::read(file).map_err(|e| e.to_string())?;
    let digest = sha(&data);
    let mut stream = Recording::open(Box::new(io::Cursor::new(data)))?;
    let mut pcm = Vec::new();
    while let Some(block) = stream.next_chunk()? {
        pcm.extend(block)
    }
    drop(stream);
    let data = fs::read(weights).map_err(|e| e.to_string())?;
    let mut engine = FileRecognizer::load(&data, lang, backend).await?;
    println!(
        "{}",
        json!({"device":engine.backend(),"samples":pcm.len(),"audio":digest,"weights":sha(&data),"pcm":sha(bytemuck::cast_slice(&pcm))})
    );
    drop(data);
    let audio = Audio::from_samples(&pcm);
    for pass in 0..=n {
        let start = Instant::now();
        let result = engine
            .transcribe(
                &audio,
                Options {
                    improve: true,
                    ..Default::default()
                },
            )
            .await?;
        let ms = start.elapsed().as_secs_f64() * 1000.;
        let text = result.text;
        println!(
            "{}",
            json!({"run":pass,"ms":ms,"transcript":sha(text.as_bytes()),"text":text,
          "windows":result.segments,"reviewWindows":result.review_windows,"checks":result.boundary_checks,
          "modelMs":result.compute_time.as_secs_f64()*1000.,"featuresMs":result.feature_time.as_secs_f64()*1000.})
        );
    }
    Ok(())
}
fn main() -> io::Result<()> {
    pollster::block_on(run()).map_err(io::Error::other)
}
