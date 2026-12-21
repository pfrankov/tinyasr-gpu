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

Higher is faster. **Bold** = fastest in that column. A dash means not measured.

| Test machine | CPU (Chrome WASM) | Native GPU | WebGPU (Chrome) |
| --- | ---: | ---: | ---: |
| MacBook Pro M4 Pro | **104×** | 5,116× (Metal + Core ML) | 1,181× |
| Linux with RTX 3090 | — | 12,534× (CUDA) | — |
| Windows with RTX 4090 | 74× (Core i7-11700KF) | **23,352×** (CUDA in WSL2) | **6,609×** |

1,000× means 1,000 seconds of audio per second of measured time. The table shows historical peaks from separate benchmarks. CPU times include the whole call after warm-up. WebGPU times cover model computation. Native tests used different audio or settings. [Current browser medians for both demo hours](docs/file-windows.md#timing) include the second pass and the wait from clicking **Improve** to seeing the result.

For continuous speech, the RTX 4090 processed one preloaded stream at **110×** with TinyASR CUDA 0.3.2, up from 94.6×. See the [streaming comparison, slow file tests and long-recording accuracy](docs/optimization/).

[File selection to full transcript](docs/startup.md) · [Browser speed, speakers and search](docs/web-performance.md) · [All benchmarks and methodology](docs/verification.md)

### Russian word error rate

**Current demo** · On the Russian hour, WER drops from **4.68%** to **4.18%** with **Improve**. On the English hour it drops from **4.64%** to **4.09%**. Both passes use the recording dictionary and ranking. [Demo scores before and after the change](docs/verification.md#one-hour-demo-wer) · [Window sizes on 218 recordings](docs/file-windows.md).

**Controlled comparison from December 20, 2026** · The table below isolates each decoder. It uses `acousticOnly: true` for TinyASR, so it omits contextual ranking and subsequent spelling corrections.

**Lower is better.** We tested every model on the [Russian FLEURS test set](https://huggingface.co/datasets/google/fleurs) (775 clips, 15,105 words) and the [one-hour Russian demo](NOTICE.md#one-hour-recordings) (7,603 words). All runs used the same scoring rules without external dictionaries or text prompts. FLEURS covers multiple speakers. We chose the demo for its clear narration by one reader.

| Model | Configuration | FLEURS | One-hour demo |
| --- | --- | ---: | ---: |
| TinyASR | First pass · beam 1 | 6.16% | 4.81% |
| TinyASR | Beam 4 alone | 5.92% | 4.55% |
| TinyASR | **Improve** | 5.92% | 4.49% |
| GigaAM v4 RNN-T | Full context · E2E · INT8 | **3.53%** | 2.03% |
| GigaAM v4 RNN-T | Full context · raw · INT8 | 5.94% | **1.84%** |
| GigaAM v4 RNN-T | Streaming 320 ms · E2E · FP32 | 4.99% | 3.30% |
| GigaAM v4 RNN-T | Streaming 320 ms · raw · FP32 | 7.28% | 2.88% |
| Whisper large-v3-turbo | Q5_0 · ggerganov | 4.62% | 4.08% |
| Whisper large-v3-turbo | Q5_0 · WhisperServer 3.1.0 | 9.04% | 7.56% |
| Whisper tiny | Q5_1 | 37.74% | 37.77% |
| Parakeet TDT v3 | 0.6B · Q4_0 | 6.22% | 5.41% |
| Nemotron 3.5 ASR | 0.6B · streaming 560 ms · INT8 | 13.19% | 9.97% |

The **Improve** row in this earlier control uses beam 4 and retains first-pass passages where the second pass missed speech. It reduced TinyASR's errors from 931 to 894 on FLEURS and from 366 to 341 on the demo.

**GigaAM v4 E2E** had the lowest WER on FLEURS. Its INT8 model files total 252.6 MB, compared with 38.3 MB for the unpacked TinyASR model. Number formatting matters here. The scorer counts `3` and `три` as different words.

The two **Whisper large-v3-turbo** files have the same name and size but different weights. We ran both in the same version of whisper.cpp with identical settings.

[Test setup and model sources](docs/verification.md#russian-asr-comparison) · [Error counts and transcript hashes (CSV)](docs/russian-wer.csv)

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

Pass `--improve` to run the draft, the five-path review and selective boundary checks in one native process. On both one-hour demos the normalized words match the improved browser text. [Native quality, time and 192 additional recordings](docs/demo-native.md#what-changed-in-tinyasr).

```sh
cargo build --locked --release --features cli,cuda --bin tinyasr
./target/release/tinyasr --backend cuda --lang ru --improve --jsonl web/example.opus
```

The native CLI supports CPU, Metal, Vulkan, DirectX 12 and CUDA. Explicit backends fail if their device is unavailable. Only `auto` allows CPU fallback. CUDA on Linux or Windows needs an NVIDIA GPU with compute capability 7.5 or later and CUDA 12 NVRTC and cuBLAS. A plain run streams the file. For review, recordings above 32 MiB of decoded audio use a local temporary file that closes with the recording. [Rust API and timing](docs/benchmarks.md#native-rust-cli).

<a id="cross"></a>
On Apple Silicon, `make linux windows` builds Linux and Windows x86-64 binaries with CUDA support. The [specialized Python package](native/README.md) covers the separate Russian CUDA, MLX and Core ML experiments.

## Tests and license

[Test scenarios](docs/scenarios.md) · [GPL-3.0-or-later](LICENSE) · [Recording credits and sources](NOTICE.md)
