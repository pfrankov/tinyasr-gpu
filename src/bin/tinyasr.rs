//! Portable native CLI. stdout contains text or one JSON document per file.
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Instant,
};
use tinyasr_gpu::{Recognizer, audio::RATE, media::Recording, model_name, native};

const HELP: &str =
    "tinyasr [--lang CODE] [--backend auto|cpu|metal|vulkan|amd|dx12] [--model FILE] [--jsonl] AUDIO...
tinyasr --lang CODE --fetch
tinyasr --list-languages
Reads WAV, FLAC, MP3, Ogg Opus and M4A (AAC/ALAC). Default language: ru.
Downloads missing models to .cache/ on first use. --model reads a local file only.
Use --backend amd to require an AMD Vulkan adapter. Only auto may switch to CPU.";

async fn run() -> Result<(), String> {
    let mut model = None;
    let mut language = "ru".to_owned();
    let mut backend = "auto".to_owned();
    let mut files = Vec::new();
    let mut jsonl = false;
    let mut fetch = false;
    let mut args = env::args_os().skip(1);
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--backend") => {
                backend = args
                    .next()
                    .and_then(|v| v.into_string().ok())
                    .ok_or("Expected backend name")?
            }
            Some("--lang") => {
                language = args
                    .next()
                    .and_then(|v| v.into_string().ok())
                    .ok_or("Expected language code")?
            }
            Some("--model") => {
                model = Some(PathBuf::from(args.next().ok_or("Expected model path")?))
            }
            Some("--jsonl") => jsonl = true,
            Some("--fetch") => fetch = true,
            Some("--list-languages") => {
                for (name, codes) in native::packages() {
                    println!("{} · {name}", codes.join(", "));
                }
                return Ok(());
            }
            Some("--help" | "-h") => {
                println!("{HELP}");
                return Ok(());
            }
            Some("--") => {
                files.extend(args.map(PathBuf::from));
                break;
            }
            Some(s) if s.starts_with('-') => return Err(format!("Invalid option {s}\n{HELP}")),
            _ => files.push(PathBuf::from(arg)),
        }
    }
    model_name(&language)?;
    let cache = Path::new(".cache");
    if fetch {
        if model.is_some() || !files.is_empty() {
            return Err(HELP.into());
        }
        let (location, _) = native::prepare(&language, cache)?;
        println!("{}", location.display());
        return Ok(());
    }
    if files.is_empty()
        || !matches!(
            backend.as_str(),
            "auto" | "cpu" | "metal" | "amd" | "vulkan" | "dx12"
        )
    {
        return Err(HELP.into());
    }
    let mut engine = None;
    let mut reported = false;
    for file in files {
        let problem = |e: String| format!("{}: {e}", file.display());
        let source = fs::File::open(&file).map_err(|e| problem(e.to_string()))?;
        let mut stream = Recording::open(Box::new(source))
            .map_err(problem)?
            .with_language(&language);
        // A rejected input must never trigger a checkpoint download.
        let first = stream.next_chunk().map_err(problem)?.ok_or("Empty audio")?;
        if engine.is_none() {
            let bytes = if let Some(path) = &model {
                native::read_local(&language, path)?
            } else {
                native::prepare(&language, cache)?.1
            };
            let asr = Recognizer::load(&bytes, &language, &backend).await?;
            eprintln!("{}", asr.backend());
            engine = Some(asr);
        }
        let asr = engine.as_mut().unwrap();
        recognize(asr, &file, stream, first, jsonl)
            .await
            .map_err(problem)?;
        if let Some(reason) = asr.fallback().filter(|_| !reported) {
            eprintln!("Using CPU: {reason}");
            reported = true;
        }
    }
    Ok(())
}

async fn recognize(
    asr: &mut Recognizer,
    path: &Path,
    mut stream: Recording,
    first: Vec<f32>,
    jsonl: bool,
) -> Result<(), String> {
    let start = Instant::now();
    let before = asr.compute_time();
    let mut segments = 0u64;
    let mut window = Some(first);
    let mut samples = 0u64;
    let mut empty = vec![];
    let mut text = String::new();
    let seconds = |n: u64| n as f64 / RATE as f64;
    while let Some(pcm) = window {
        let part = asr.transcribe(&pcm).await?;
        segments += 1;
        let end = samples + pcm.len() as u64;
        if part.is_empty() {
            empty.push([seconds(samples), seconds(end)]);
        } else {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&part);
        }
        samples = end;
        window = stream.next_chunk()?;
    }
    if jsonl {
        let record = serde_json::json!({
            "file":path.file_name().unwrap_or_default().to_string_lossy(),
            "duration_s":seconds(samples),"text":text,"backend":asr.backend(),
            "empty_ranges_s":empty,"segments":segments,
            "compute_s":(asr.compute_time()-before).as_secs_f64(),
            "elapsed_s":start.elapsed().as_secs_f64(),
        });
        println!("{record}");
    } else {
        println!("{text}");
    }
    Ok(())
}

fn main() -> ExitCode {
    match pollster::block_on(run()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
