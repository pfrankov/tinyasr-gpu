# Context and word ranking in Improve

This report covers the original second-pass experiment. See [first-pass ranking and demo WER](first-pass.md) for the current behavior, downloads and results.

[Try Instant Voice to Text](https://pfrankov.github.io/tinyasr-gpu/) · [Run the benchmarks](../benchmarks.md#measure-the-improve-button) · [SDK example](../recognition.md#javascript) · [Earlier pass](../improve/)

**Improve made 115 fewer word errors across 4,102 recordings.** The previous version made 23,515 errors on 187,067 reference words. This version made 23,400. Most of the difference came from the small frequency model. On ten meetings the difference was just four errors, too small to predict a gain on a new meeting.

Measured on December 19, 2026 against [4f4e1f4](https://github.com/pfrankov/tinyasr-gpu/commit/4f4e1f4aa25bc8fbc316bffb330549f6aee6b2ae). We used an Apple M4 Pro MacBook Pro with 24 GiB of memory, macOS 27.2.1 and Chrome 159.0.8154.110. The audio, speech checkpoint, beam width, quiet speech adjustment and missing-phrase check were fixed. The comparison starts from the previous **Improve** result. It excludes the 7,974 training clips.

## Accuracy

Each entry counts word edits against a reference. The first five columns of results isolate different sources of evidence. The last column shows what the app uses. Each comparison uses the same final speech candidates and observes the same file boundaries.

| Recordings | Previous | Dictionary only | Phrases only | Both | Frequency model only | All |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Russian FLEURS test | 894 | 894 | 894 | 894 | 879 | 879 |
| English FLEURS test | 1,169 | 1,169 | 1,169 | 1,169 | 1,158 | 1,158 |
| Ukrainian FLEURS test | 926 | 926 | 926 | 926 | 909 | 909 |
| Russian Balalaika | 4,463 | 4,462 | 4,462 | 4,461 | 4,433 | 4,431 |
| English AMI meetings | 13,410 | 13,409 | 13,409 | 13,409 | 13,407 | 13,406 |
| Five FLEURS development splits | 2,653 | 2,653 | 2,653 | 2,653 | 2,617 | 2,617 |
| **Total** | **23,515** | **23,513** | **23,513** | **23,512** | **23,403** | **23,400** |

The [corpus table](quality.csv) gives the counts, durations, word and character denominators and audio fingerprints. WER dropped from 12.570% to 12.509% overall. Of the 4,102 files, 122 improved, 15 worsened and 3,965 kept the same error count. No file went blank. German development speech had eight fewer word errors but one additional character error.

- On the three FLEURS test splits alone, WER went from **6.785% to 6.688%** (2,989 → 2,946 errors in 44,051 words). We improved 50 files and worsened seven. Most clips are too short for a previous utterance to help. On Russian file `1628414149916945631.wav` the previous second pass wrote “Памело Фергюсон”. The new model picked “Памела Фергюсон” from the competing readings. The name “Карпендо” in `13632175593719991398.wav` was still wrong.
- Across 193 longer Russian files, WER went from **7.082% to 7.031%**. The previous and new versions made 7,030 and 6,989 character errors respectively. A separate experiment that also injected repeated names into the decoder improved three files and worsened three with no net word gain. It sometimes changed grammatical endings. We kept the recording dictionary at the ranking stage.
- On the ten [AMI recordings](meetings.csv), WER went from **29.908% to 29.899%**. Four meetings improved, one worsened and five tied. We scored the complete mixed headset signal, including overlapping speech, against one chronological reference. Overlaps and disfluencies make this a demanding test. The score does not measure speaker identification.

We resampled groups with replacement 10,000 times, keeping both outputs together. The descriptive 95% ranges for the WER difference in percentage points were −0.137 to −0.061 for FLEURS test, −0.081 to −0.021 for Balalaika and −0.023 to +0.002 for AMI. The grouping units were 350 FLEURS sentence IDs across languages, 30 Balalaika source recordings and ten meetings. The small AMI sample is consistent with no effect.

### Additional controls

The final three rows of the CSV are excluded from the total. One hour of deliberately repeated Russian FLEURS dev sentences gave 311 → 303 errors, with 307 from phrase context alone. This stress test put different readings of the same sentence into one recording. It overrepresents repetition. On the [48-entry dictionary check](../recognition.md#names-and-technical-terms), both builds recovered 24/36 clean targets and 19/36 noisy targets, with no dictionary term inserted in the 16 unrelated controls per condition. Total word errors on the noisy set tied and character errors increased by two.

## How the ranker works

1. Beam 4 already scores multiple paths. The CPU decoder and WebGPU shader now return up to three additional complete spoken paths with relative scores, word times and token margins. They keep the original speech-versus-silence decision. The GPU uses remaining space in the existing 2,401-word output slot. The primary always fits and no partial alternative is eligible. There is one encoder pass and one GPU readback per batch.
2. The worker processes completed windows in recording order. A temporary dictionary retains up to 1,024 strong word forms. It also remembers up to 512 pairs of neighbouring words for eight windows. The most recent snippets can help resolve a close spelling. A selected alternative never teaches itself. Starting another file creates empty state.
3. Only a single differing word in otherwise matching word sequences qualifies. The model scores the acoustic gap, the difference in frequency-table membership and the difference in weakest-token margins. A four-coefficient logistic model supplies the base score. Bounded dictionary and phrase bonuses are applied separately. Repetition alone cannot promote a word more than two character edits away. Explicit dictionary forms, mixed alphabets and accent-only differences are protected. The whole winning path supplies the text, punctuation and timestamps.
4. The app checks for missing phrases against the first transcript and carries manual edits across by time. Nothing in this step updates the user's persistent vocabulary. Only **Improve** runs the ranker. The normal transcript and live microphone previews retain their original one-best decode.

The [ranking code](../../web/rerank.js) works across the speech catalog. A recording language with no matching frequency table uses only the acoustic and in-recording evidence. The five tables are [Bloom filters](../../ranking/) of frequent alphabetic forms, with potential false positives. Each contains eight bits per retained word, with six probes per lookup. They report approximate membership only. The ranking step cannot generate a new word outside the candidates.

## Size

The ranker fits four numerical coefficients. Most of the additional data is the separate word table. In the build measured here, the app prefetched this file at low priority and the SDK first requested it for beam 4. The current SDK downloads it with the speech checkpoint. Run `prepareModel(language)` while online to prepare both passes.

| Language | Entries | Download including attribution |
| --- | ---: | ---: |
| English, French | 131,072 each | 131,584 bytes each |
| Ukrainian, German | 262,144 each | 262,656 bytes each |
| Russian | 393,216 | 393,728 bytes |

In the [capacity experiment](capacity.csv), we compared equal-size filters from 128 to 960 KiB across Russian, English and Ukrainian. For each size we refitted the same four coefficients. Negative deltas mean fewer word errors. This screening step scored one-word changes in isolation, before the final safeguards. It used development speech and a subset of 95 Russian long files selected by source ID. On Russian dev and that long subset together, 384 KiB saved 29 errors and 960 KiB saved 28. English showed no gain from increasing 128 KiB. Ukrainian improved slightly at 256 KiB. The final build uses different sizes by language and shares one set of coefficients.

The [local release sizes](sizes.csv) increased by 13,318 bytes for the entire importable SDK and 15,026 bytes for the standalone HTML. The WASM and worker rows are components of those builds, so do not add them to the bundle totals. No frequency table is embedded in either bundle. A verified browser cache can serve it again without a network transfer.

### First download

In a [separate first-pass check](downloads.csv) the Russian picker stayed open for three seconds while local responses shared a 100 Mbit/s link. The new build requested six assets and the previous one five. Median time from choosing the file to the first paragraph was 0.901 → 0.922 s. With a warm cache both builds made zero model requests and took 0.083 → 0.082 s. Transcripts, timestamps and speaker assignments matched. There were only two pairs. This measures overlap on a controlled link and cannot predict connection setup or transfer time from GitHub.

## Processing time

We ran the [actual Improve button](../../scripts/benchmark-improve.mjs) on both one-hour samples. Each of four pairs used two fresh browsers with alternating version order. Each browser finished its standard transcription before the first click. We repeated Improve after undo for a total of 32 clicks. The weights came from pinned local fixtures. Model time includes ranking and excludes downloading, file preparation and UI updates. Click time runs through the first animation frame after the updated text is ready. The [raw timings](runs.csv) also include the complete SDK calls.

| Hour and click | Previous model, s | Current model, s | Previous click, s | Current click, s |
| --- | ---: | ---: | ---: | ---: |
| Russian, first | 6.131 (6.000) | 6.138 (6.016) | 6.243 (6.121) | 6.250 (6.140) |
| English, first | 5.845 (5.642) | 5.859 (5.594) | 5.939 (5.742) | 5.958 (5.686) |
| Russian, repeat | 6.073 (6.017) | 6.274 (6.012) | 6.145 (6.087) | 6.349 (6.083) |
| English, repeat | 5.852 (5.695) | 5.999 (5.789) | 5.920 (5.761) | 6.068 (5.864) |

Cells show the median and the minimum in parentheses. Current median model rates on the first click were 586.5× in Russian and 614.4× in English. Best rates were 598.4× and 643.5×. The repeat medians were 573.8× and 600.2× (best 598.8× and 621.9×). Timings varied with background load. The small first-click differences are within that variation. Repeat clicks took 0.20 s and 0.15 s longer at the median.

The [batch runner](verification.csv) spent 239 ms on alternative readout, word timing for competing readings and ranking over 25.63 hours of speech, or about 9.3 ms per hour. This excludes decoder work to return the extra paths. The click measurements already include this work.

The [one-worker CPU test](cpu.csv) used an 11.04-second Russian clip containing “Памела Фергюсон”. Four batches of five warm calls in old, new, new, old order took 622.8 → 621.8 ms per SDK call at the median, with minima of 619.4 and 614.6 ms. Model time went from 619.8 to 618.2 ms. The current median rate was 17.9×, with a best of 18.1×. This short test does not characterize a full CPU hour.

## Data and reproduction

- FLEURS audio and references come from [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) under CC BY 4.0. [Training inputs](train.csv) are the Russian, English and Ukrainian training splits. We fitted the four coefficients on 2,750 non-tied comparisons. The remaining policy choices used development data. The Russian test split had also been used to study how often an alternative could help. No reference text is passed to the deployed model.
- For the [other FLEURS files](../optimization/inputs.csv) and [Balalaika](../benchmarks.md#corpora-and-accuracy), keep files separate. Balalaika supplies machine transcripts. Results against them need not track a human reader's preference. The repeated-sentence control sorts Russian dev clips by file name within each sentence ID, keeps groups of at least two clips and concatenates their original float PCM with 100 ms of silence between readings.
- For the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/download/), use [manual annotations 1.6.2](https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip) and each [pinned mixed headset WAV](https://huggingface.co/datasets/ggfox00000/dia-AMICorpus-all/tree/a249db53de253a3a0a864c93a51d613159dfec7c/amicorpus). Take non-punctuation words with start and end times in each participant's XML. Sort by start time then participant ID. The first six meetings helped identify unsafe common-word changes. The remaining four were an additional check on new conversations. AMI audio and transcripts are credited to the AMI consortium under CC BY 4.0.
- Run the [candidate capture and replay](../benchmarks.md#measure-the-improve-button) on the original WAVs. `base` uses the previous winner, `memory` enables both recording features, `model` enables the frequency model alone and `all` combines them. The [reference scorer](../../native/tinyasr_cuda/score.py) normalizes Unicode, case, punctuation and Russian е/ё. The scores precede the app's subsequent spelling suggestions and manual edits. We checked the replay against two complete runs of the compiled browser pipeline for each row. The [verification log](verification.csv) includes the output digest and decision counts.

To reproduce this historical fit, use the [original training code and tables](https://github.com/pfrankov/tinyasr-gpu/tree/5c320086a16ff5639418b1032eec510fcca5a031). The current version uses denser word tables with the same four coefficients. Capture each training split in its own directory as below. Use the [existing corpus layout](../optimization/reproduce.md) with a manifest, WAVs in `audio/` and the original `references.tsv`. Prepare the pinned `en-ru-uk.tzf.gz` in `.cache` and run from the repository root.

```sh
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
for language in ru en uk
do
  folder=".cache/$language-train"
  node scripts/benchmark-batches.mjs "$folder" 1 "$language" --candidates > "$folder/paths.jsonl"
done
uv run scripts/train-ranker.py .cache/ru-train .cache/en-train .cache/uk-train
```
