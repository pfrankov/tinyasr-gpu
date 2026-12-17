# TinyASR GPU

TinyASR GPU transcribes long recordings locally. Use the Rust command-line tool or add speech recognition to a website with a single JavaScript module. The browser SDK uses WebGPU and falls back to the CPU through WebAssembly. Your files and transcript stay on your device.

**[Open Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/)** · [Quick start](#quick-start) · [JavaScript API](#javascript-api) · [Native builds](#native-builds) · [Benchmarks](#benchmarks)

## Instant Voice to Text

Instant Voice to Text is an [example app](web/app.js) built with the TinyASR GPU SDK. This 32-second recording shows the first model download, an hour of *White Nights* transcribed in English, and a timestamped TXT export. Turn on sound to hear the second reader at `28:18` as the player highlights each word. [Download the MP4 (4.45 MB)](https://raw.githubusercontent.com/pfrankov/tinyasr-gpu/main/docs/instant-voice-to-text.mp4).

https://github.com/user-attachments/assets/d3243559-575d-47ff-ab10-2a775df5a0bf

The demo runs at normal speed. On this run the speech model processed one hour of audio in 4.27 seconds, **843×** real time. The app calculates the multiplier before rounding the displayed time. The download, audio preparation and speaker analysis are timed separately. [See how long it takes to start reading](docs/verification.md#time-to-text).

Check **Audio language**, then **drop audio or video anywhere on the page** or select **Choose file**. Transcription starts automatically. You can also select **Transcribe sample** to try one of the [one-hour recordings](#one-hour-samples).

Drop another recording directly onto the transcript to replace it. The app stops the current job and opens the new file immediately. If the first audio window is unreadable, the previous transcript stays available. Click the logo or app name to return to the start and release the workers. **New file** keeps the speech model ready for up to a minute between recordings.

**Speaker detection runs automatically** alongside transcription. A single voice gives you plain text with timestamps. When the app finds several voices, select the speaker count above the transcript to rename participants, jump to their first lines or adjust the count. Select a name in the text to correct an individual line or add a participant. Copy and TXT include timestamps and any visible names.

In the English sample, select **2 speakers**, choose **28:18** and press **Play** to hear the second reader. The Russian sample has one reader. Check short replies and overlapping speech against the audio. See [timings, error rates and limits](docs/diarization.md) for recordings with up to 21 participants.

**Search the transcript** with `/`. Try `crying girl` in the English sample or `девочка осталась сиротой` in the Russian one. Search finds related passages even when the words differ. One counter and one pair of arrows take you through the results in recording order. Click a timestamp to listen.

If your browser’s first language is Russian (`ru` or `ru-*`), the interface, audio language and sample start in Russian. Otherwise they start in English. You can choose from [94 audio language options](#languages-and-model-downloads) without changing the interface. The app does not detect the language from the recording.

**Supported inputs** include WAV, FLAC, MP3, M4A (AAC or ALAC), Ogg Opus, **MP4 and MOV**. Choose mono or stereo sound at 8–96 kHz. For video, the browser reads the audio track locally. There is no video preview or upload. You can listen to the extracted sound, search, seek and export the same way as for an audio file. See [video formats and limits](#video-inputs).

## Quick start

Install stable Rust with rustup and Node.js 22 or later. Run these commands from the repository root.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run standalone
```

Open `target/instant-voice-to-text.html` directly in the browser. It includes both one-hour samples. On first use the app downloads the selected language package from GitHub and two shared speaker models (29.8 MB) from Hugging Face.

**To work offline**, select the audio language and click **Download now** while connected. Once you see **Models saved in this browser**, reopen the same HTML file offline in the same profile. You can remove speaker models independently under **Models and sample audio**. If speaker analysis fails, the transcript remains available without names.

To include [semantic search](#transcript-search) offline, search a recording in that language once while online. The search model downloads on demand and has a separate cache.

| Goal | Command | Output |
| --- | --- | --- |
| Open the app from disk | `npm run standalone` | `target/instant-voice-to-text.html` |
| Host the app on a static site | `npm run build` | Contents of `dist/` |
| Add recognition to another site | `npm run sdk` | `target/sdk/tinyasr.mjs` and optional `tinyasr.d.mts` types |
| Transcribe from the terminal | `make cli` | `target/release/tinyasr` |
| Build for Linux and Windows from a Mac | `make linux windows` | [Two x86-64 executables](#cross) |

### Host the app

```sh
npm run build
npm start
```

Open [localhost](http://127.0.0.1:8787/). Set `PORT` to change the development port. For deployment, serve `dist/` over HTTPS, use `application/wasm` for WASM files, allow `blob:` workers and allow downloads from `raw.githubusercontent.com`.

For speaker labeling, allow `https://huggingface.co` and its signed download redirects to `https://*.hf.co` in `connect-src`. No audio, names or speaker embeddings are uploaded.

The hosted app keeps its runtime in the open tab. Reloading the site or fetching a sample requires a connection. Use the standalone HTML file for offline sessions.

## JavaScript API

Run `npm run sdk` and copy `target/sdk/tinyasr.mjs` into your site. This single module includes WebAssembly, the worker code and the model catalog. The UI, recordings and weights are separate.

```js
import { Transcriber } from './tinyasr.mjs';

const asr = new Transcriber({ language: 'en' });

export async function recognize(file) {
  const result = await asr.transcribe(file);
  return result.text;
}

window.addEventListener('pagehide', () => asr.close());
```

Pass a `File` or `Blob` directly to `transcribe()`. Reuse the same instance for successive files. For timed output, read `result.segments`. Each segment has `start` and `end` times in seconds, `text` and approximate word timings. To display text as it arrives, handle `segment` events in `onProgress` as the [example app](web/app.js) does.

For an early waveform, pass `onWaveform({ start, end, total, levels })` in the same options object. Each decoded window arrives before its text. Times are in seconds and `total` may be unknown. The `Uint8Array` holds one level per 100 ms. The later `segment` carries the same levels, so draw each window only once.

Run `npm run start:sdk` to serve just `target/sdk/` at [localhost](http://127.0.0.1:8787/). The [SDK guide in Russian](sdk/README.md) covers HTML and TypeScript examples, bundlers, progress events, cancellation, model caching and backend selection.

### Automatic speaker labels

Instant Voice to Text enables the SDK’s joint mode for every file. When integrating the SDK, pass `diarization: true` to share one decoder across both models. Calling `transcribe(file)` alone only runs speech recognition.

```js
import { Transcriber, labelSpeakers } from './tinyasr.mjs';

const engine = new Transcriber({ language: 'en' });

export async function transcribeMeeting(file, signal, onParagraph) {
  const result = await engine.transcribe(file, {
    signal,
    diarization: true,
    onProgress(event) {
      if (event.type === 'segment' && event.text) onParagraph(event);
    }
  });
  const voices = result.diarization;
  const rows = voices?.speakerCount > 1
    ? labelSpeakers(result.segments, voices.turns)
    : result.segments;
  return { rows, voices, speakerError: result.speakerError };
}

window.addEventListener('pagehide', () => engine.close());
```

An early `segment` is ready to display. The `transcribed` event signals that all the words are available even if speaker analysis is still running. Use `onSpeakerProgress` for the second model pipeline. The resolved result contains the original segments and either `diarization` or `speakerError`. Build the final view from `rows` so a change inside a paragraph can start a new line. The original word times stay intact.

`voices.regroup(n)` revises the expected count without reading the file or running a model again. Omit `n` to restore automatic grouping. Use `diarize(file)` on its own for speaker intervals without ASR. See the [API types](sdk/tinyasr.d.mts) and [benchmark guide](docs/benchmarks.md#speaker-diarization).

### Video inputs

The app and SDK read MP4 and QuickTime MOV, including files with H.264 or HEVC video. Only the sound is decoded. Tested audio formats include AAC-LC, Apple Lossless and linear PCM. In a file with several tracks the reader prefers the first enabled audio track in a supported format. It reads the movie index, skips unrelated tracks and applies normal-speed edits, leading gaps and encoder delay on the same 16 kHz clock used for recognition.

Use `onAudio(blob)` in `transcribe` to request a playback source. For ordinary audio this is the input. For video the callback receives a local mono WAV when decoding finishes. Transcription and speaker analysis start on the first decoded samples. If decoding stops after a partial transcript, `onAudio(blob, partialSeconds)` returns the recognized prefix for review. Playback storage costs about **115 MB per hour** of video. Omit the callback for text-only integrations.

A video without sound, an unsupported codec such as AC-3, surround audio, reverse edits or speed changes needs a new export. A standard MP4 with mono or stereo AAC is a good choice. Movie indexes are limited to 64 MiB and one million audio chunks. The fragmented MP4 reader accepts up to four million audio samples in the container’s sample tables. The review WAV is limited to 4 GiB. The app needs no FFmpeg installation.

## Benchmarks

[Run the benchmarks](docs/benchmarks.md) · [Results by machine](docs/verification.md) · [Individual runs (CSV)](docs/benchmarks.csv) · [Accuracy](docs/verification.md#accuracy)

**Browser SDK, ASR only.** For the current app, see [combined speech and speaker timings](docs/diarization.md#combined-processing). Each call in the table below transcribed a full hour from scratch after a short warm-up. The best column shows the fastest of six measured runs per language in Chrome. Model time, speed and full call are medians.

| Machine | One-hour sample | Best | Model time | Median speed | Full SDK call |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro M4 Pro | English | 1,094× | 3.292 s | 1,093× | 3.549 s |
| MacBook Pro M4 Pro | Russian | 1,042× | 3.464 s | 1,039× | 3.710 s |
| Windows with RTX 4090 | English | 6,577× | 0.561 s | 6,414× | 1.209 s |
| Windows with RTX 4090 | Russian | 6,019× | 0.604 s | 5,959× | 1.222 s |

**Model speed** is the duration of processed audio divided by the time spent running the speech model. An hour of audio in six seconds of model time gives 600×. The app uses the same timer for the speed indicator and the model time next to the filename.

Model time excludes weight downloads and verification, engine startup, file reads and audio preparation. Overlapping computation counts once. The full SDK call also includes preparation and result delivery. A first call can take longer while the model downloads.

Performance depends on the recording, device and browser. See the [browser comparison](docs/verification.md#browser) and [breakdown by processing stage](docs/verification.md#profile).

**Native benchmarks** use separate timers and input formats. See the [MacBook Pro MLX and Core ML runs](docs/verification.md#native-macbook), [RTX 4090 CUDA runs](docs/verification.md#native-cuda), [Rust CLI results](docs/verification.md#rust-cli) and [RTX 3090 vs RTX 4090 on identical corpora](docs/verification.md#nvidia). The [archived 20-core M4 Pro results](docs/verification.md#apple-reference) come from a different Mac.

## Reviewing a transcript

- **Play the recording.** Playback starts only when you press **Play**. Pause, skip 10 seconds in either direction or set the speed from 0.5× to 2×. If your browser cannot play the format, you can still transcribe and export the file.
- **Jump to a passage.** Select a word or a paragraph timestamp. For an exact position, click the time to the left of the waveform and enter `12:34`, `1:02:03` or a number of seconds such as `754`. Word positions are approximate.
- **Navigate the waveform.** Hover to preview the text at that point. With the timeline focused, use the arrow keys to move between segments, or Home and End to reach the first and last segments.
- **Follow the audio.** The transcript scrolls independently while the player and export controls stay visible. Scrolling manually pauses tracking. Click **Follow playback** to return to the current phrase.
- **Find a passage.** Press `/` to search, Enter for the next result and Shift+Enter for the previous one. Esc clears the query and collapses search on mobile. Searching leaves playback in place.
- **Copy or save.** Every paragraph shows its start time. **Copy** and **Save as TXT** put one paragraph on each line, prefixed with a timestamp such as `[00:12]` or `[01:06:25]`. You can export as soon as the first segment appears. **Stop** keeps the completed portion. Save the text before opening another recording. TXT files use UTF-8.
- **Continue without labels.** At **Text ready**, the entire transcript is available. Speaker progress moves to the transcript toolbar. Select the × there to keep the text without names, or choose **New file** to move on. Wait for the speaker count if you want names in your export.
- **Choose a theme.** The app follows the system theme by default and remembers manual light or dark overrides. The background stays still when reduced motion is enabled.

### Transcript search

Each timestamped paragraph is one search unit. Exact occurrences appear as you type. A CPU worker compares the query to the existing paragraphs and adds relevant passages to the same list. A paragraph with a literal hit never gets a second entry for similarity. If the model finishes while you are reading, the selected passage stays put.

The recording language selects a [pinned model and vocabulary](web/search-models.js). Search uses no GPU, sends no text to a server and never stores the transcript index on disk. It releases the worker and index when you clear the field, change recordings, return home or leave search idle for a minute. The verified model files remain available until removed under **Models and sample audio**.

| Recording | Model | First search download |
| --- | --- | ---: |
| Russian | [StaRSE](https://huggingface.co/BorisTM/starse) | 11.9 MB |
| English | [Blink 8M INT8](https://huggingface.co/minishlab/blink-8M-int8) | 8.4 MB |
| 64 other supported recording options | [Univo multilingual INT8](https://huggingface.co/univo-models/static-similarity-mrl-multilingual-int8-128) | 15.3 MB shared |

The worker starts after a brief pause on a query of at least three letters, or two for Chinese, Japanese and Korean scripts. Numbers, punctuation and shorter input still find literal matches. The model is unnecessary when every paragraph already contains the text. The remaining 28 recording options use literal matching. If a download fails, the retry control appears in the same field. Search in the language of the recording and check the audio for context. A similar passage can still be the wrong one. See [measured latency and retrieval checks](docs/verification.md#transcript-search).

### One-hour samples

Both recordings come from Fyodor Dostoevsky’s *White Nights*. Choose English or Russian under **Audio language** and click the sample. The app transcribes all 3,600 seconds on each run.

| Language | Recording | Readers | Audio |
| --- | --- | --- | ---: |
| English | [Constance Garnett’s translation](https://librivox.org/white-nights-other-stories-by-fyodor-dostoyevsky/) | Jennifer Anne Shivel and Bill Boerst | [2.49 MB](web/example-en.opus) |
| Russian | [Original Russian text](https://librivox.org/557) | Valery Yakovlev | [2.43 MB](web/example.opus) |

The hosted app fetches only the sample you select. The standalone HTML contains both recordings, which share one model package. Download that package once to try both samples offline. The sample control is hidden for other languages.

## Languages and model downloads

The [catalog](native/tinyasr_cuda/checkpoint.json) maps **94 language, dialect and script options** to **37 model packages**. Each compressed download is 30.1–39.7 MB.

- Building the app or changing languages downloads no weights. Speech and speaker downloads start when you click **Download now** or after the engine reads the first valid audio segment. [Search](#transcript-search) downloads its own model on first use. The requests contain no recording, filename, transcript or search query.
- English, Russian and Ukrainian share `en-ru-uk.tzf`. French and German share `fr-de.tzf`. Japanese also supports hiragana and katakana output.
- Each language has one package assignment. English uses `en-ru-uk`, Persian uses `fa` and Bengali uses `bn`. The older `en-fa` package adds no unique languages.
- All downloads use pinned upstream revisions. For transcription, the loader checks the byte length and SHA-256 of both the archive and the decompressed weights. Rust validates the language before parsing tensors.
- For diarization, the loader checks the size and SHA-256 of each [speaker model](web/voice-models.js) before use. Their two cache entries are independent of the transcription language cache.
- The browser keeps up to four recently used compressed packages in IndexedDB. If persistent storage is unavailable or full, the latest package remains available for the life of the tab. Clearing site data removes the cache. Removing a package under **Models and sample audio** affects every language that shares it.

## Browser execution

The runtime requires WebAssembly SIMD, [JavaScript Promise Integration](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Suspending), Web Workers, Web Crypto, `Intl.Segmenter` and `DecompressionStream`. The browser selects a WebGPU adapter. The page cannot select a specific graphics card or invoke CUDA or Core ML directly.

Pass the entire recording to `transcribe(file)`. The SDK reads up to 512 KiB per request and keeps the audio decoder and resampler state between reads. It splits the recording at quiet points within 16-second windows. On large files, workers can prepare the next batch while the GPU processes the current one.

**WebGPU** returns the first segment separately for recordings of at least two minutes, then sends up to eight more so you can start reading. The rest uses batches of up to 12 independent windows for encoding and up to 96 for token search. The SDK adjusts batch sizes to memory, core count and adapter limits. Each window retains its boundaries and context. Text, audio levels and word timings arrive in recording order.

**Auto** uses the CPU if the browser cannot acquire an adapter or create a device. If the GPU is lost mid-file, the engine resumes on the CPU, replaying only windows it has not yet returned. **CPU only** skips the GPU request. The SDK’s explicit `backend: 'webgpu'` setting reports a device error if WebGPU fails.

For recordings of at least a minute, the CPU path uses up to six workers. Set `cpuWorkers: 1` to reduce memory use. The example app keeps the engine ready for another file for one minute, then releases model memory. You can continue to review, play and export the recording. In your own application, call `asr.close()` when you are done.

### Publishing the demo

[GitHub Actions](https://github.com/pfrankov/tinyasr-gpu/actions/workflows/pages.yml) builds and tests the [hosted demo](https://pfrankov.github.io/tinyasr-gpu/) on pushes to `main`, manual runs from `main` and when the repository becomes public. While the repository is private, the workflow runs a dry push and leaves `gh-pages` unchanged.

For a public repository, the [workflow](.github/workflows/pages.yml) publishes the tested contents of `dist/` to the root of `gh-pages`, then checks that [the live revision](https://pfrankov.github.io/tinyasr-gpu/revision.txt) matches the source commit. Model weights and the README video stay out of the deployment. Only the publish job uses the repository’s dedicated `PAGES_DEPLOY_KEY` secret. If you revoke the key, remove its entry from **Deploy keys** as well.

## Native builds

| Hardware | Build | Runtime option | Languages |
| --- | --- | --- | --- |
| Apple Silicon | Rust CLI | `--backend metal` | Full catalog |
| AMD Radeon on Linux or Windows | Rust CLI | `--backend amd` requires an AMD Vulkan adapter | Full catalog |
| Other GPUs on Linux or Windows | Rust CLI | `--backend vulkan` or, on Windows, `--backend dx12` | Full catalog |
| CPU | Rust CLI or `make cpu` | `--backend cpu` | Full catalog |
| NVIDIA CUDA on Linux x86-64 | `make cuda` | `--device cuda` | Russian |
| Apple Silicon with MLX | `make metal` | `--device metal` | Russian |
| Apple Silicon with MLX and Core ML | `make coreml` | `--device metal-ane` | Russian |

### Portable Rust CLI

```sh
cargo build --locked --release --features cli --bin tinyasr
./target/release/tinyasr --list-languages
./target/release/tinyasr --lang en --fetch
./target/release/tinyasr --lang en web/example-en.opus > english.txt
./target/release/tinyasr --lang ru web/example.opus > example.txt
```

For your own recordings, select the language and, optionally, a backend or JSON Lines output.

```sh
./target/release/tinyasr --lang uk --backend amd meeting.m4a > meeting.txt
./target/release/tinyasr --lang de --jsonl talk.wav interview.mp3 > recordings.jsonl
```

The defaults are `--lang ru` and `--backend auto`. The CLI downloads missing packages to `.cache/` in the current directory. Use `--fetch` to download or verify the selected package in advance, or `--model PATH` to use a local file exclusively. The Windows executable is `tinyasr.exe`. The Rust CLI runs without Node.js, Python or a system FFmpeg installation.

Only `auto` can fall back to the CPU. An unavailable explicit backend returns an error. The `amd` backend prefers a discrete AMD adapter. The CLI writes text or JSON Lines to stdout and sends device and download information to stderr.

With `--jsonl`, each file produces one record. `compute_s` measures encoder and decoder time in seconds. Model speed is `duration_s / compute_s`. The `segments` count includes windows with no speech. `elapsed_s` includes subsequent audio preparation and starts after the CLI opens the file, reads the first window and initializes the model.

Use `make cli` to build only, `make model LANGUAGE=ja` to prepare the Japanese package or `make amd` to test an AMD adapter with a short recording. For a CPU build without GPU dependencies, add `--no-default-features` to the Cargo command or run `make cpu`.

<a id="cross"></a>
### Cross-compile for Linux and Windows on Apple Silicon

Install Rust with rustup, Make and [uv](https://docs.astral.sh/uv/). The first build installs Zig and cargo-zigbuild locally under `target/cross/`.

```sh
rustup target add x86_64-unknown-linux-gnu x86_64-pc-windows-gnu
make linux windows
```

| Target | Command | Executable |
| --- | --- | --- |
| Linux x86-64, glibc 2.31+ | `make linux` | `target/x86_64-unknown-linux-gnu/release/tinyasr` |
| Windows x64 | `make windows` | `target/x86_64-pc-windows-gnu/release/tinyasr.exe` |

Both builds include Vulkan support for AMD Radeon. Windows also supports Direct3D 12. The binaries exclude model weights, Python and GPU drivers. You can also build directly on the target system with the Cargo command above. To verify an AMD card and its Vulkan driver, run the executable on that machine with `--backend amd tests/fixtures/ru.wav` and check the adapter reported on stderr.

### CUDA, Metal and Core ML for Russian speech

The [native package](native/) provides batch and streaming recognition for Russian. Version 0.3.1 uses Python 3.12 with PyTorch and Triton on NVIDIA, or MLX and Core ML on Apple Silicon.

Install [uv](https://docs.astral.sh/uv/) and Make. Choose `make cuda`, `make metal` or `make coreml`. Each target creates `native/.venv`, verifies the pinned dependencies and model, installs the package and transcribes a short test recording on the selected device. Use `make wheel` to build the wheel without running inference.

```sh
make coreml
native/.venv/bin/tinyasr-ru transcribe meeting.wav result.txt --model .cache/en-ru-uk.tzf --device metal-ane
```

CUDA requires Linux x86-64 with glibc, a C compiler, Python headers and a driver compatible with CUDA 12.8. The Apple backends require macOS 15 or later on arm64. Hybrid mode checks the Core ML compute plan for preferred convolution placement. The system decides where each operation runs. The Python package requires FFmpeg for M4A files.

See [device setup in Russian](native/docs/ru.md), [Core ML profiles](native/docs/performance.md) and [streaming recognition](native/README.md).

## Tests and licensing

```sh
make test test-cli
npx playwright install chromium
make test-web
make test-speakers
make test-video
```

To require hardware WebGPU in an installed Chrome browser, run `CHROME_CHANNEL=chrome REQUIRE_WEBGPU=1 make test-web`. For batch tests, [prepare the verified model archive](docs/verification.md#repeat) and run `make test-gpu`. `make test-video` uses FFmpeg with libx264 and libx265 to create temporary test files and checks muted playback. The [test scenarios](docs/scenarios.md) and [verification report](docs/verification.md) cover long files and timestamped exports.

The [TinyASR code and models](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e) are licensed under [GPL-3.0-or-later](LICENSE). See [NOTICE.md](NOTICE.md) for recording credits, sources and redistribution terms.
