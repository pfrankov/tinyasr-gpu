# TinyASR GPU

Turn audio and video into text on your device. Use the browser app, JavaScript SDK, or command-line tool. Your files and transcripts are not uploaded.

**[Try the browser app](https://pfrankov.github.io/tinyasr-gpu/)** · [Speed](#benchmarks) · [Russian WER](#russian-word-error-rate) · [Build and use](#quick-start)

https://github.com/user-attachments/assets/d3243559-575d-47ff-ab10-2a775df5a0bf

## Try the app

1. Choose the language spoken in your recording.
2. Drop a file onto the page, choose **Record** to use your microphone or try **Transcribe sample**.
3. Click a timestamp to listen, press `/` to search, or save the transcript as a TXT file.

The app labels different voices. You can rename speakers or fix a label. It supports WAV, FLAC, MP3, M4A, Ogg Opus, MP4, and MOV. For video, it reads only the sound.

Use **Dictionary** to save names and technical terms in this browser. For example, `GitHub | git hub` offers the preferred spelling when the two words are heard. Click a dotted underline or double-click any word to [listen and compare spellings](docs/recognition.md#check-a-word). Pick a suggestion, edit it or type your own. **Correct** saves your spelling for the recording language. Ordinary words keep their capitalization in each sentence.

The app [checks spellings](docs/recognition.md#automatic-corrections) against clear mentions throughout the recording. It corrects strong matches automatically and flags a short list of disputed words for review. This browser can remember up to 1,024 spellings per recording language. Your edits take priority.

For uploads and microphone recordings, the browser looks for a quiet cut between 10 and 20 seconds. While recording, it revises short drafts so words appear before a full window is ready. On the first pass, Russian, Ukrainian, English, French and German can use a close second choice for part of a word. The ranker checks the spelling against a small frequency table and earlier phrases in this recording. [Compare speed and accuracy](docs/ranking/first-pass.md).

**Improve** gives the same model up to 24 seconds of context and five decoder paths (beam 5). It reuses speaker turns to prefer quiet changes of voice, while keeping the original paragraph times and your edits. Where two passes disagree near an audio cut or a word has low confidence, it listens again with the words on both sides together. These short checks use beam 1 and require **no additional model download**. You can read or listen while it runs. **Stop** keeps the current text and **Undo improvement** restores it after completion. [How it works](docs/recognition.md#improve-a-recording) · [Why we use 5 + 1](docs/verification.md#beam-widths-for-improve)

The one-hour samples use [Goncharov in Russian and Dostoevsky in English](NOTICE.md#one-hour-recordings). Both build a temporary dictionary as speech arrives, rank alternatives using earlier phrases and correct spellings just like a new upload. They start with no personal terms or saved history. The book only supplies the reference for scoring. **WER** shows the word error rate of the displayed text. Edits change the score and stay in the sample. Your recordings keep personalization and have no reference score. [Browser results](docs/verification.md#one-hour-demo-wer).

Click **WER** in either sample to show or hide a [native CUDA benchmark on one RTX 4090](docs/demo-native.md). It compares TinyASR, GigaAM v4, Parakeet TDT v3 and Whisper large-v3-turbo on that recording. The browser displays the measured times, speed relative to real time and WER without downloading the other models. The large speed figure in the player still measures your device.

When you drag in a file, open the file picker or start recording, the app requests missing data for the selected language in parallel. Both passes reuse the same weights, including the word table where available (320.5–960.5 KiB). The browser uses WebGPU if available and CPU otherwise. See the [language and model list](native/tinyasr_cuda/checkpoint.json).

### Record your voice

Choose **Record** and allow [microphone access](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia). New words appear as you speak. The app can check the latest audio every 128 ms on a fast device. It briefly waits for more speech when the last word is uncertain. Short words can still arrive together. [Compare word latency and CPU/GPU time](docs/file-windows.md#live-speech).

Scroll up to read earlier lines and select **Jump to latest** to follow the conversation again.

During quiet stretches the app checks for changes in the sound before asking the model for another draft. Switch to another tab and it keeps recording and processing complete phrases. Return to see the latest words. [See how much work this saves](docs/verification.md#live-efficiency).

Speaker names appear beside the timestamps as soon as the app distinguishes two voices. If the estimate briefly drops back to one, the labels stay in place. The app can still refine the last phrase and speaker assignments as it hears more speech. A single-speaker recording stays unlabeled.

Pause and resume as needed. **Finish recording** releases the microphone, completes the last phrase and finalizes the speaker groups. Playback, word review, search, **Improve** and TXT export work just as they do for uploaded audio. On first use the browser downloads the models while it records. If they are still loading when you finish, processing continues from the buffered audio. To have the models ready before a meeting, choose **Download now** for the language you plan to use.

Use the download icon next to the title to keep the original WAV, including if transcription fails. **Cancel** discards the take. If the system interrupts the audio stream, the app stops and keeps the audio it has already received. Download the file before leaving the result. The app keeps no recording library.

The browser needs a secure context such as GitHub Pages over HTTPS or localhost. Keep the tab open and the device awake. An hour of mono PCM16 at 16 kHz uses about 115 MB. Available browser storage, memory and the WAV size limit determine how long a take can be. See the [microphone checks](docs/verification.md#microphone-recording).

## Benchmarks

### Transcription speed

**24,010× peak · 23,103× median on one RTX 4090.** The [batched CUDA test](docs/verification.md#model-only) ran the encoder and decoder on one hour of Russian speech with the acoustic features already in memory. The fastest of seven runs took 149.94 ms and the median took 155.83 ms. [Individual times and hashes](docs/cuda-compute.json)

### Native transcription on one RTX 4090

How long does it take to turn an hour of decoded audio into text? We used **native CUDA for every model** on the same Windows PC. TinyASR ran through [WhisperServer’s file engine](docs/demo-native.md#what-the-times-measure) with both passes, ranking and boundary checks. Each model received the identical waveform for a given language. Times are medians of three warm runs.

| Model | Russian time | Speed | WER ↓ | English time | Speed | WER ↓ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TinyASR · WhisperServer | 2.176 s | 1,655× | 4.18% | 1.969 s | 1,828× | 4.09% |
| Parakeet TDT v3 | 5.064 s | 711× | 4.75% | 4.669 s | 771× | 2.40% |
| GigaAM v4 RNN-T | 5.446 s | 661× | 2.00% | 7.346 s | 490× | 3.36% |
| Whisper large-v3-turbo | 88.002 s | 41× | 3.63% | 69.533 s | 52× | 2.31% |

The Russian hour is *An Ordinary Story*. The English hour is *White Nights*. Whisper large-v3 repeated a phrase for more than 40 minutes on both recordings. [Full results, including the failed runs](docs/demo-native.md) · [All timings](docs/demo-native.csv)

[Browser measurements by device](docs/verification.md#browser-sdk-on-one-hour-recordings) · [Live CUDA](docs/optimization/) · [Run the benchmarks](docs/benchmarks.md)

### Russian word error rate

All four engines ran natively on **the same Apple M4 Pro using Metal**. Each started fresh for each of the 775 Russian FLEURS test clips. WER divides total word edits by 15,105 reference words. Lower is better.

| Model | Configuration | Metal engine | Edits | FLEURS WER |
| --- | --- | --- | ---: | ---: |
| Whisper large-v3-turbo | Q5_0 · ggerganov | whisper.cpp | 698 | 4.62% |
| TinyASR | File quality · beam 5 | WhisperServer | 832 | 5.51% |
| Parakeet TDT v3 | 0.6B · Q4_0 | parakeet.cpp | 940 | 6.22% |
| Whisper tiny | Q5_1 | whisper.cpp | 5,700 | 37.74% |

[Clip preparation and scoring](docs/verification.md#russian-asr-comparison) · [Error counts and transcript hashes](docs/russian-wer.csv)

## Quick start

### Run the browser app locally

Install stable Rust with [rustup](https://rustup.rs/) and Node.js 22 or later. Run these commands from the repository root:

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run standalone
```

Open `target/instant-voice-to-text.html`. To use it offline, select a language and click **Download now** while online. Reopen the same file later in the same browser profile.

To host the app, run `npm run build` and serve `dist/` over HTTPS. Use `npm start` to preview it locally.

### JavaScript API

Run `npm run sdk` and copy `target/sdk/tinyasr.mjs` to your site.

```js
import { Transcriber } from './tinyasr.mjs';

const asr = new Transcriber({ language: 'en' });
const result = await asr.transcribe(file); // File or Blob
console.log(result.text, result.segments); // Text and timed segments
// Call asr.close() when you are done.
```

For a dictionary-free comparison use `asr.transcribe(file, { acousticOnly: true })`. [Compare the beam widths](docs/benchmarks.md#measure-demo-wer).

Pass `{ diarization: true }` as the second argument to detect speakers. For a [custom vocabulary and word review](docs/recognition.md#javascript), pass `{ dictionary: ['Ada Lovelace', 'GitHub | git hub'], wordScores: true }`. Use `prepareModel('en')` to cache speech and ranking data for both passes, and `prepareSpeakerModels()` to cache speaker models. Call `asr.warmup({ diarization: true })` to initialize saved models. See the [SDK guide](sdk/README.md) for examples and TypeScript types.

### Native builds

```sh
make cli
./target/release/tinyasr --lang en meeting.m4a > transcript.txt
```

Pass `--improve` to run the draft, the five-path review and selective boundary checks in one native process. On both one-hour demos the normalized words match the improved browser text. [Native quality, time and 192 additional recordings](docs/demo-native.md#other-recordings).

```sh
cargo build --locked --release --features cli,cuda --bin tinyasr
./target/release/tinyasr --backend cuda --lang ru --improve --jsonl web/example.opus
```

The native CLI supports CPU, Metal, Vulkan, DirectX 12 and CUDA. Explicit backends fail if their device is unavailable. Only `auto` allows CPU fallback. CUDA on Linux or Windows needs an NVIDIA GPU with compute capability 7.5 or later and CUDA 12 NVRTC and cuBLAS. A plain run streams the file. For review, recordings above 32 MiB of decoded audio use a local temporary file that closes with the recording. [Rust API and timing](docs/benchmarks.md#native-rust-cli).

<a id="cross"></a>
On Apple Silicon, `make linux windows` builds Linux and Windows x86-64 binaries with CUDA support. The [specialized Python package](native/README.md) covers the separate Russian CUDA, MLX and Core ML experiments.

## Tests and license

[Test scenarios](docs/scenarios.md) · [GPL-3.0-or-later](LICENSE) · [Recording credits and sources](NOTICE.md)
