# TinyASR GPU

Turn audio and video into text on your device. Use the browser app, JavaScript SDK, or command-line tool. Your files and transcripts are not uploaded.

**[Try the browser app](https://pfrankov.github.io/tinyasr-gpu/)** · [Speed](#benchmarks) · [Build and use](#quick-start)

https://github.com/user-attachments/assets/d3243559-575d-47ff-ab10-2a775df5a0bf

## Try the app

1. Choose the language spoken in your recording.
2. Drop a file onto the page, or click **Transcribe sample**.
3. Click a timestamp to listen, press `/` to search, or save the transcript as a TXT file.

The app labels different voices. You can rename speakers or fix a label. It supports WAV, FLAC, MP3, M4A, Ogg Opus, MP4, and MOV. For video, it reads only the sound.

The first run downloads the models it needs. The browser uses WebGPU if available and CPU otherwise. See the [language and model list](native/tinyasr_cuda/checkpoint.json).

## Benchmarks

WebGPU vs. CPU in Chrome, using the same file on each machine.

| Machine | WebGPU speedup |
| --- | ---: |
| MacBook Pro (M4 Pro) | **6.2×** |
| Windows PC (RTX 4090) | **50.5×** |

[More benchmarks](docs/verification.md)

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

Pass `{ diarization: true }` as the second argument to detect speakers. See the [SDK guide](sdk/README.md) for examples and TypeScript types.

### Native builds

```sh
make cli
./target/release/tinyasr --lang en meeting.m4a > transcript.txt
```

The Rust CLI runs on CPU, Metal, Vulkan, or DirectX 12. It downloads missing models as needed. Use `--backend auto` to allow CPU fallback.

<a id="cross"></a>
On Apple Silicon, `make linux windows` builds Linux and Windows x86-64 binaries. For Russian speech on CUDA, MLX, or Core ML, see the [native package](native/README.md).

## Tests and license

[Test scenarios](docs/scenarios.md) · [GPL-3.0-or-later](LICENSE) · [Recording credits and sources](NOTICE.md)
