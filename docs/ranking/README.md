# Context and word ranking

[First-pass measurements](first-pass.md) · [Improve](../improve/) · [SDK example](../recognition.md#javascript) · [Reproduction](../benchmarks.md#measure-the-improve-button)

## How the ranker works

The [ranker](../../web/rerank.js) can choose among readings supplied by the
recognizer. It cannot insert arbitrary words from the vocabulary. The first
pass considers close token choices within a word. Improve can compare entire
sequences. Both paths process committed text in recording order.

A temporary dictionary remembers strong readings. Nearby phrases and a small
language-specific word table supply evidence when two readings have close
acoustic scores. The personal dictionary takes priority. A language without
a word table uses the acoustic and recording evidence alone.

The [word tables](../../ranking/) use Bloom filters. A hit can be a false
positive, so the ranker also checks word shape, case and the score gap.
[Table settings](word-tables.csv) record the space and accuracy trade-off.
The downloaded table is at most 983,552 bytes for any language.

## Accuracy

The [candidate ranking study](quality.csv) uses one set of captured paths
to isolate the effect of each feature. A beam of four supplied these paths.
The user-facing [Improve action](../recognition.md#improve-a-recording)
uses beam 5 and selective boundary checks.

| Evidence used to rank the candidates | Word edits | WER |
| --- | ---: | ---: |
| Repeated words | 23,513 | 12.569% |
| Neighbouring words | 23,513 | 12.569% |
| Both recording features | 23,512 | 12.569% |
| Frequency model | 23,403 | 12.510% |
| Combined evidence | 23,400 | 12.509% |

These totals cover 4,102 recordings and 187,067 reference words. The scoring
excludes the training material, synthetic term checks and repetition probes.
The [per-recording verification](verification.csv) covers all input groups.
[Model capacity trials](capacity.csv) use development data only.

## Processing time

The [ranking runs](runs.csv) separate active compute, SDK completion and the
user-visible click. Each recording has four first clicks and four repeat
clicks after undo. [CPU trials](cpu.csv) report model and complete call times
by batch size. The [transfer trace](downloads.csv) distinguishes an empty
cache from the next load with saved weights. For measured production window
sizes, see [first pass and Improve](../file-windows.md#timing).

## Data and reproduction

- FLEURS audio and references come from [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data) under CC BY 4.0. [Training inputs](train.csv) are the Russian, English and Ukrainian training splits. We fitted the four coefficients on 2,750 non-tied comparisons. The remaining policy choices used development data. The Russian test split had also been used to study how often an alternative could help. No reference text is passed to the deployed model.
- For the [other FLEURS files](../optimization/inputs.csv) and [Balalaika](../benchmarks.md#corpora-and-accuracy), keep files separate. Balalaika supplies machine transcripts. Results against them need not track a human reader's preference. The repeated-sentence control sorts Russian dev clips by file name within each sentence ID, keeps groups of at least two clips and concatenates their original float PCM with 100 ms of silence between readings.
- For the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/download/), use [manual annotations 1.6.2](https://groups.inf.ed.ac.uk/ami/AMICorpusAnnotations/ami_public_manual_1.6.2.zip) and each [pinned mixed headset WAV](https://huggingface.co/datasets/ggfox00000/dia-AMICorpus-all/tree/a249db53de253a3a0a864c93a51d613159dfec7c/amicorpus). Take non-punctuation words with start and end times in each participant's XML. Sort by start time then participant ID. The first six meetings helped identify unsafe common-word changes. The remaining four were an additional check on new conversations. AMI audio and transcripts are credited to the AMI consortium under CC BY 4.0.
- Run the [candidate capture and replay](../benchmarks.md#measure-the-improve-button) on the original WAVs. Disable personal hints and avoid carrying context across files.

The training script takes a separate directory for each language. Keep
every evaluation split separate from the training data.

```sh
export CHROME_CHANNEL=chrome TINYASR_MODELS_DIR="$PWD/.cache"
for language in ru en uk
do
  folder=".cache/$language-train"
  node scripts/benchmark-batches.mjs "$folder" 1 "$language" --candidates > "$folder/paths.jsonl"
done
uv run scripts/train-ranker.py .cache/ru-train .cache/en-train .cache/uk-train
```
