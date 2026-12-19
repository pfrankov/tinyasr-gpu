# Word membership tables

These are language data for the optional second pass in [TinyASR GPU](../README.md). The tables stay separate from the speech checkpoints, standalone HTML and SDK. They contain no recordings or user dictionaries.

Each file starts with a 512-byte attribution notice. The rest is a Bloom filter. We selected the most frequent lowercase alphabetic words of at least three characters from the language list, retained one entry per byte of filter capacity and applied six bit probes. Each filter reports approximate membership. It cannot supply words, identify speakers or recover the original frequency counts. A positive result may be a collision.

To rebuild the tables with Python 3.12 and compare the bytes, run the following commands from the repository root.

```sh
uv run scripts/build-rank-lexicons.py target/lexicons
for code in de en fr ru uk
do
  cmp "target/lexicons/$code.bin" "ranking/$code.bin"
done
```

## Attribution

The `.bin` files are adaptations of the frequency data in Robyn Speer's [wordfreq 3.1.1](https://pypi.org/project/wordfreq/3.1.1/). These derived data are distributed separately under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Preserve this notice with the tables and identify further changes. See the [source credits and citations](https://github.com/rspeer/wordfreq#license).

Sources include [Google Books Ngrams](https://books.google.com/ngrams), [Google Books Syntactic Ngrams](https://commondatastorage.googleapis.com/books/syntactic-ngrams/index.html), the [Leeds Internet Corpus](http://corpus.leeds.ac.uk/list.html) from the University of Leeds Centre for Translation Studies, [Wikipedia](https://www.wikipedia.org/), [ParaCrawl](https://paracrawl.eu/) and [OpenSubtitles](https://www.opensubtitles.org/) through [OPUS OpenSubtitles 2018](https://opus.nlpl.eu/OpenSubtitles.php).

The [SUBTLEX lists](https://crr.ugent.be/programs-data/subtitle-frequencies) are freely available data from Marc Brysbaert and colleagues. The lists credited by wordfreq include SUBTLEX-US (M. Brysbaert and B. New), SUBTLEX-UK (W. J. B. van Heuven, P. Mandera, E. Keuleers and M. Brysbaert), SUBTLEX-CH (Q. Cai and M. Brysbaert), SUBTLEX-DE (M. Brysbaert, M. Buchmeier, M. Conrad, A. M. Jacobs, J. Bölte and A. Böhl) and SUBTLEX-NL (E. Keuleers, M. Brysbaert and B. New).
