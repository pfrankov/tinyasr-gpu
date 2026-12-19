"""Build both demo word sequences from pinned public-domain book excerpts.

Run with the directory containing en.txt, ru1.html and ru2.html (NOTICE.md).
No transcriber output, model or network service is used to build these files.
"""

import argparse
import html
import json
import re
import sys
from pathlib import Path

from verify_demo import CLIPS, WEB, verify

sys.path.insert(0, str(WEB.parent / "native"))
from tinyasr_cuda.score import norm

SOURCE = {
    "en.txt": "8a3cba4cb71387c07de8d67e3b70e794b2cd985a9a7df55c36a78aaa9c3433f4",
    "ru1.html": "3308b75a622931e708af1b34eeca3a52f633092c5d8d512116ef2dc3b4f9f438",
    "ru2.html": "f448e65b3a13230d8fdff0481af27d3ce221ddec5fca821cfb08e20c705e5d0c",
}


def through(text, marker):
    if text.count(marker) != 1:
        raise ValueError(f"Ambiguous cut at {marker}")
    return text[:text.index(marker) + len(marker)]


def english(folder):
    # Both spoken headings are outside the MP3 cuts in verify_demo.py.
    text = (folder / "en.txt").read_text(encoding="utf-8").split("\nFIRST NIGHT\n", 1)[1]
    text = through(text, "gives me no rest by day or by night.")
    return text.replace("\nSECOND NIGHT\n", " ")


def russian(folder):
    paragraphs = []
    for chapter in (1, 2):
        page = (folder / f"ru{chapter}.html").read_text(encoding="cp1251")
        page = page[page.index("<h3>Ночь"):]
        for _, body in re.findall(r"<(h3|z)>(.*?)</\1>", page, re.S):
            prose = re.sub(r"<fn>.*?</fn>|<sup>.*?</sup>", " ", body, flags=re.S)
            paragraphs.append(html.unescape(re.sub(r"<[^>]*>", "", prose)))
    text = through(" ".join(paragraphs), "совсем деревянный и такой же старый, как бабушка")

    # Audible cuts in the continuous M4B. Count the complete words of the
    # false start before the second break, and omit the unfinished syllable.
    intro = ("This is a LibriVox recording. All LibriVox recordings are in the public domain. "
             "For more information or to volunteer please visit LibriVox dot org. "
             "This reading by Яковлев Валерий. ")
    full = intro + "Федор Михайлович Достоевский. Белые ночи. "
    for anchor, prefix in [
        ("Ночь вторая", full),  # 24:28
        ("Я патетически замолчал", "Я. The end of the part one. " + intro +
         "Федор Достоевский. Белые ночи. Ночь вторая. Часть вторая. Night two part two. "),  # 47:59
        ("Половину истории вы уже знаете", "The end of the night two part two. " + full +
         "История Настеньки. White Nights. History of Nastenka. "),  # 57:07
    ]:
        if text.count(anchor) != 1:
            raise ValueError(f"Ambiguous chapter boundary at {anchor}")
        text = text.replace(anchor, prefix + anchor)
    # The reader skips this clause at 33:06 and reads the abbreviation at 03:00 aloud.
    return text.replace("уходящий приятель хохочет, выйдя за дверь, тут же дает самому себе слово ", "").replace(
        "и т.\xa0д.", "и так далее"
    )


def build(folder, check):
    for name, digest in SOURCE.items():
        verify(folder / name, digest)
    for language, extract in (("en", english), ("ru", russian)):
        file, audio = CLIPS[language]
        verify(WEB / file, audio)
        words = norm(extract(folder))
        vocabulary = sorted(set(words))
        ids = {word: i for i, word in enumerate(vocabulary)}
        reference = dict(audio=audio, vocabulary=vocabulary, words=[ids[w] for w in words])
        data = (json.dumps(reference, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        target = WEB / Path(file).with_suffix(".wer.json")
        if check:
            if target.read_bytes() != data:
                raise ValueError(f"Reference changed for {language}")
        else:
            target.write_bytes(data)
        print(language, len(words), "words,", len(data), "bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    build(args.sources, args.check)
